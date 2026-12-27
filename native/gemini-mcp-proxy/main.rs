// Standalone native stdio<->HTTP bridge for the Antigravity CLI (`agy`) App-MCP
// integration. Replaces launching a full Electron/Chromium process (~220 MB RAM)
// per `agy` instance with a tiny pure-Rust std binary (~2 MB RSS).
//
// Protocol parity with src/main/services/geminiMcpProxy.ts (the Electron proxy
// the app falls back to); src/main/services/cliAgents.geminiMcpProxy.test.ts
// runs the same scenarios against both:
//   ACCORD_AGENTS_MCP_URL   e.g. http://127.0.0.1:<port>/mcp
//   ACCORD_AGENTS_MCP_TOKEN per-run bearer token
//
// Every request with an id gets an answer: the app's result, or a JSON-RPC
// error when the request failed or its response broke off. A failed request is
// never sent again: the app runs a tool before it answers, so a lost answer
// does not mean the tool did not run.
//
// `--self-check` prints SELF_CHECK_TOKEN and exits without touching the
// network. The build runs it before it stamps the binary
// (scripts/build-gemini-mcp-proxy.mjs), and the app before it registers the
// binary for agy (src/main/services/cliAgents/gemini/mcpProxyConfig.ts).

use std::env;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const SELF_CHECK_ARG: &str = "--self-check";
const SELF_CHECK_TOKEN: &str = "accordagents-gemini-mcp-proxy ok";
const INCOMPLETE_RESPONSE: &str = "the response ended before it was complete";

fn main() {
    if env::args_os().skip(1).any(|arg| arg.to_str() == Some(SELF_CHECK_ARG)) {
        let mut out = io::stdout().lock();
        let _ = writeln!(out, "{}", SELF_CHECK_TOKEN);
        let _ = out.flush();
        return;
    }

    let url = env::var("ACCORD_AGENTS_MCP_URL").unwrap_or_default();
    let token = env::var("ACCORD_AGENTS_MCP_TOKEN").unwrap_or_default();
    if url.is_empty() || token.is_empty() {
        let _ = writeln!(
            io::stderr(),
            "accord_agents MCP bridge: missing ACCORD_AGENTS_MCP_URL/ACCORD_AGENTS_MCP_TOKEN."
        );
        process::exit(1);
    }

    let parsed_url = match parse_http_url(&url) {
        Ok(u) => Arc::new(u),
        Err(err) => {
            let _ = writeln!(io::stderr(), "accord_agents MCP bridge: invalid URL: {err}");
            process::exit(1);
        }
    };
    let token = Arc::new(token);
    let stdout_lock = Arc::new(Mutex::new(()));

    let mut reader = io::stdin().lock();
    let mut line: Vec<u8> = Vec::new();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => process::exit(0),
            Ok(_) => {
                // A last line without its newline is dropped as stdin ends,
                // as the Electron proxy does.
                if line.last() != Some(&b'\n') {
                    process::exit(0);
                }
                let text = String::from_utf8_lossy(&line);
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let payload = trimmed.to_string();
                let u = Arc::clone(&parsed_url);
                let t = Arc::clone(&token);
                let out = Arc::clone(&stdout_lock);
                thread::spawn(move || {
                    forward(&u, &t, &payload, &out);
                });
            }
            Err(_) => process::exit(0),
        }
    }
}

struct ParsedUrl {
    connect_addr: String,
    host_header: String,
    path_and_query: String,
}

fn parse_http_url(raw: &str) -> Result<ParsedUrl, String> {
    let rest = raw
        .strip_prefix("http://")
        .ok_or_else(|| "only http:// URLs are supported".to_string())?;
    let (authority, path_and_query) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if authority.is_empty() {
        return Err("missing host".to_string());
    }
    let (host, port) = if let Some(after_bracket) = authority.strip_prefix('[') {
        let end = after_bracket
            .find(']')
            .ok_or_else(|| "unterminated IPv6 host".to_string())?;
        let ipv6 = &after_bracket[..end];
        let tail = &after_bracket[end + 1..];
        let port = if let Some(p) = tail.strip_prefix(':') {
            p.parse::<u16>().map_err(|_| "invalid port".to_string())?
        } else if tail.is_empty() {
            80
        } else {
            return Err("invalid authority".to_string());
        };
        (format!("[{ipv6}]"), port)
    } else if let Some(colon) = authority.rfind(':') {
        let h = &authority[..colon];
        let p = authority[colon + 1..]
            .parse::<u16>()
            .map_err(|_| "invalid port".to_string())?;
        (h.to_string(), p)
    } else {
        (authority.to_string(), 80)
    };
    Ok(ParsedUrl {
        connect_addr: format!("{host}:{port}"),
        host_header: authority.to_string(),
        path_and_query: path_and_query.to_string(),
    })
}

fn write_line(stdout_lock: &Mutex<()>, json_line: &str) {
    let _guard = stdout_lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut out = io::stdout().lock();
    let _ = out.write_all(json_line.as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

fn forward(url: &ParsedUrl, token: &str, line: &str, stdout_lock: &Mutex<()>) {
    let req_val = match parse_json(line) {
        Ok(v) => v,
        Err(_) => {
            write_line(
                stdout_lock,
                r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}"#,
            );
            return;
        }
    };

    let ids = request_ids(&req_val);

    let response_text = match post_json(url, token, line) {
        Ok(Some(text)) => text,
        // 202/204: the app accepted notifications and has nothing to say.
        Ok(None) => return,
        Err(err) => {
            write_errors(stdout_lock, &ids, &err);
            return;
        }
    };
    let trimmed = response_text.trim();
    if trimmed.is_empty() {
        write_errors(stdout_lock, &ids, "the app answered with an empty body");
        return;
    }
    match parse_json(trimmed) {
        Ok(JsonValue::Array(items)) => {
            for item in items {
                write_line(stdout_lock, &item.to_compact_json());
            }
        }
        Ok(other) => {
            write_line(stdout_lock, &other.to_compact_json());
        }
        Err(err) => write_errors(stdout_lock, &ids, &err),
    }
}

/// The ids of the requests in a line: one request, or each one of a batch.
/// Notifications have none and are never answered.
fn request_ids(message: &JsonValue) -> Vec<&JsonValue> {
    match message {
        JsonValue::Array(items) => items
            .iter()
            .filter_map(|item| item.object_field("id"))
            .collect(),
        other => other.object_field("id").into_iter().collect(),
    }
}

fn write_errors(stdout_lock: &Mutex<()>, ids: &[&JsonValue], reason: &str) {
    let message = format!("AccordAgents MCP bridge request failed: {reason}");
    for id in ids {
        write_line(stdout_lock, &jsonrpc_internal_error(id, &message));
    }
}

fn jsonrpc_internal_error(id: &JsonValue, message: &str) -> String {
    let mut s = String::with_capacity(96 + message.len());
    s.push_str(r#"{"jsonrpc":"2.0","id":"#);
    id.write_compact(&mut s);
    s.push_str(r#","error":{"code":-32603,"message":"#);
    write_json_string(message, &mut s);
    s.push_str("}}");
    s
}

/// The app's answer to one POST: `None` for 202/204 (nothing to answer), the
/// body of any other 2xx, or why the request failed. A body that breaks off
/// before its end (Content-Length or chunked) is a failure, never a shorter
/// answer.
fn post_json(url: &ParsedUrl, token: &str, body: &str) -> Result<Option<String>, String> {
    let mut stream =
        TcpStream::connect(&url.connect_addr).map_err(|e| format!("connect failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(REQUEST_TIMEOUT));
    let _ = stream.set_write_timeout(Some(REQUEST_TIMEOUT));

    let body_bytes = body.as_bytes();
    let req_head = format!(
        "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nAccept: application/json\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        url.path_and_query,
        url.host_header,
        token,
        body_bytes.len()
    );
    stream
        .write_all(req_head.as_bytes())
        .and_then(|_| stream.write_all(body_bytes))
        .and_then(|_| stream.flush())
        .map_err(|e| format!("write failed: {e}"))?;

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    let n = reader
        .read_line(&mut status_line)
        .map_err(|e| format!("read status failed: {e}"))?;
    if n == 0 {
        return Err("empty HTTP response".to_string());
    }
    let status_code = parse_status_code(&status_line)?;

    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    loop {
        let mut header_line = String::new();
        let read = reader
            .read_line(&mut header_line)
            .map_err(|e| format!("read header failed: {e}"))?;
        if read == 0 {
            return Err(INCOMPLETE_RESPONSE.to_string());
        }
        if header_line == "\r\n" || header_line == "\n" {
            break;
        }
        if let Some((name, value)) = header_line.split_once(':') {
            let name_lc = name.trim().to_ascii_lowercase();
            let val = value.trim();
            if name_lc == "content-length" {
                if let Ok(len) = val.parse::<usize>() {
                    content_length = Some(len);
                }
            } else if name_lc == "transfer-encoding" && val.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
        }
    }

    if status_code == 202 || status_code == 204 {
        return Ok(None);
    }
    let raw_body = if chunked {
        read_chunked_body(&mut reader)?
    } else if let Some(len) = content_length {
        let mut buf = Vec::new();
        read_exactly(&mut reader, len, &mut buf)?;
        buf
    } else {
        let mut buf = Vec::new();
        reader
            .read_to_end(&mut buf)
            .map_err(|e| format!("read body failed: {e}"))?;
        buf
    };

    let text = String::from_utf8_lossy(&raw_body).into_owned();
    if (200..300).contains(&status_code) {
        return Ok(Some(text));
    }
    let snippet: String = text.chars().take(200).collect();
    if snippet.is_empty() {
        Err(format!("HTTP {status_code}"))
    } else {
        Err(format!("HTTP {status_code}: {snippet}"))
    }
}

/// Appends exactly `len` bytes to `out`, growing it as they arrive rather
/// than trusting a length the response announced.
fn read_exactly<R: Read>(reader: &mut R, len: usize, out: &mut Vec<u8>) -> Result<(), String> {
    let read = reader
        .take(len as u64)
        .read_to_end(out)
        .map_err(|e| format!("read body failed: {e}"))?;
    if read != len {
        return Err(INCOMPLETE_RESPONSE.to_string());
    }
    Ok(())
}

fn parse_status_code(line: &str) -> Result<u16, String> {
    let mut parts = line.split_whitespace();
    let _http = parts
        .next()
        .ok_or_else(|| "malformed HTTP status line".to_string())?;
    let code_str = parts
        .next()
        .ok_or_else(|| "missing HTTP status code".to_string())?;
    code_str
        .parse::<u16>()
        .map_err(|_| format!("invalid HTTP status code: {code_str}"))
}

/// A chunked body up to its terminating zero-size chunk. A body that ends
/// anywhere before it (before the first size line, between chunks, inside a
/// chunk) is an error, so the request it answers gets a JSON-RPC error.
fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let mut size_line = String::new();
        let n = reader
            .read_line(&mut size_line)
            .map_err(|e| format!("read chunk size failed: {e}"))?;
        if n == 0 || !size_line.ends_with('\n') {
            return Err(INCOMPLETE_RESPONSE.to_string());
        }
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(hex, 16)
            .map_err(|_| format!("invalid chunk size: {hex:?}"))?;
        if size == 0 {
            // The body ends with the empty line after the trailer fields
            // (unused); an answer that stops before it is cut off too.
            let mut trailer = String::new();
            loop {
                trailer.clear();
                let read = reader
                    .read_line(&mut trailer)
                    .map_err(|e| format!("read chunk trailer failed: {e}"))?;
                if read == 0 || !trailer.ends_with('\n') {
                    return Err(INCOMPLETE_RESPONSE.to_string());
                }
                if trailer == "\r\n" || trailer == "\n" {
                    return Ok(out);
                }
            }
        }
        read_exactly(reader, size, &mut out)?;
        let mut chunk_end = String::new();
        let read = reader
            .read_line(&mut chunk_end)
            .map_err(|e| format!("read chunk end failed: {e}"))?;
        if read == 0 {
            return Err(INCOMPLETE_RESPONSE.to_string());
        }
        if chunk_end != "\r\n" && chunk_end != "\n" {
            return Err("malformed chunked body".to_string());
        }
    }
}

// --- Minimal RFC 8259 JSON parser & compact serializer ----------------------

enum JsonValue {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<JsonValue>),
    Object(Vec<(String, JsonValue)>),
}

impl JsonValue {
    fn object_field(&self, key: &str) -> Option<&JsonValue> {
        match self {
            JsonValue::Object(entries) => {
                // Match JavaScript JSON.parse semantics: last duplicate key wins.
                entries.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v)
            }
            _ => None,
        }
    }

    fn to_compact_json(&self) -> String {
        let mut out = String::new();
        self.write_compact(&mut out);
        out
    }

    fn write_compact(&self, out: &mut String) {
        match self {
            JsonValue::Null => out.push_str("null"),
            JsonValue::Bool(true) => out.push_str("true"),
            JsonValue::Bool(false) => out.push_str("false"),
            JsonValue::Number(raw) => out.push_str(raw),
            JsonValue::String(s) => write_json_string(s, out),
            JsonValue::Array(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    item.write_compact(out);
                }
                out.push(']');
            }
            JsonValue::Object(entries) => {
                out.push('{');
                for (i, (k, v)) in entries.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_json_string(k, out);
                    out.push(':');
                    v.write_compact(out);
                }
                out.push('}');
            }
        }
    }
}

fn write_json_string(s: &str, out: &mut String) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                let code = c as u32;
                out.push_str(&format!("\\u{code:04x}"));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

fn parse_json(input: &str) -> Result<JsonValue, String> {
    let mut parser = JsonParser {
        bytes: input.as_bytes(),
        pos: 0,
    };
    let val = parser.parse_value(0)?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() {
        return Err("trailing tokens in JSON".to_string());
    }
    Ok(val)
}

impl<'a> JsonParser<'a> {
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b' ' | b'\t' | b'\r' | b'\n' => self.pos += 1,
                _ => break,
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue, String> {
        if depth > 256 {
            return Err("JSON nesting too deep".to_string());
        }
        self.skip_ws();
        match self.peek() {
            Some(b'n') => self.parse_literal(b"null", JsonValue::Null),
            Some(b't') => self.parse_literal(b"true", JsonValue::Bool(true)),
            Some(b'f') => self.parse_literal(b"false", JsonValue::Bool(false)),
            Some(b'"') => self.parse_string().map(JsonValue::String),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'-' | b'0'..=b'9') => self.parse_number(),
            _ => Err("unexpected token in JSON".to_string()),
        }
    }

    fn parse_literal(&mut self, lit: &[u8], val: JsonValue) -> Result<JsonValue, String> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err("invalid JSON literal".to_string())
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            items.push(self.parse_value(depth)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonValue::Array(items));
                }
                _ => return Err("expected ',' or ']' in array".to_string()),
            }
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.pos += 1; // '{'
        let mut entries = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(entries));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err("expected string key in object".to_string());
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err("expected ':' after object key".to_string());
            }
            self.pos += 1;
            let val = self.parse_value(depth)?;
            entries.push((key, val));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonValue::Object(entries));
                }
                _ => return Err("expected ',' or '}' in object".to_string()),
            }
        }
    }

    fn parse_number(&mut self) -> Result<JsonValue, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                self.pos += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err("invalid number".to_string()),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err("invalid fractional number".to_string());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err("invalid exponent in number".to_string());
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let raw = std::str::from_utf8(&self.bytes[start..self.pos])
            .map_err(|_| "invalid UTF-8 in number".to_string())?;
        Ok(JsonValue::Number(raw.to_string()))
    }

    fn parse_string(&mut self) -> Result<String, String> {
        self.pos += 1; // opening '"'
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self
                    .bytes
                    .get(self.pos)
                    .ok_or_else(|| "unterminated escape".to_string())?;
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\x08'),
                    b'f' => out.push('\x0c'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&code) {
                            let saved = self.pos;
                            let paired = if self.bytes.get(self.pos..self.pos + 2) == Some(b"\\u") {
                                self.pos += 2;
                                match self.parse_hex4() {
                                    Ok(low) if (0xDC00..=0xDFFF).contains(&low) => Some(low),
                                    _ => {
                                        self.pos = saved;
                                        None
                                    }
                                }
                            } else {
                                None
                            };
                            if let Some(low) = paired {
                                let cp = 0x10000
                                    + (((code as u32 - 0xD800) << 10) | (low as u32 - 0xDC00));
                                out.push(char::from_u32(cp).unwrap_or('\u{FFFD}'));
                            } else {
                                // Match JS JSON.parse tolerance for truncated emoji surrogates.
                                out.push('\u{FFFD}');
                            }
                        } else if (0xDC00..=0xDFFF).contains(&code) {
                            out.push('\u{FFFD}');
                        } else {
                            let ch = char::from_u32(code as u32)
                                .ok_or_else(|| "invalid unicode scalar".to_string())?;
                            out.push(ch);
                        }
                    }
                    _ => return Err("invalid JSON escape".to_string()),
                }
                continue;
            }
            if b < 0x20 {
                return Err("unescaped control character in string".to_string());
            }
            // Fast path: scan unescaped UTF-8 run until quote, backslash, or control char.
            let run_start = self.pos;
            while self.pos < self.bytes.len() {
                let c = self.bytes[self.pos];
                if c == b'"' || c == b'\\' || c < 0x20 {
                    break;
                }
                self.pos += 1;
            }
            let slice = std::str::from_utf8(&self.bytes[run_start..self.pos])
                .map_err(|_| "invalid UTF-8 in string".to_string())?;
            out.push_str(slice);
        }
        Err("unterminated JSON string".to_string())
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        let slice = self
            .bytes
            .get(self.pos..self.pos + 4)
            .ok_or_else(|| "truncated \\u escape".to_string())?;
        self.pos += 4;
        let s = std::str::from_utf8(slice).map_err(|_| "invalid \\u escape".to_string())?;
        u16::from_str_radix(s, 16).map_err(|_| "invalid hex in \\u escape".to_string())
    }
}
