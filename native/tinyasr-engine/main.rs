//! Recognizes one recording with TinyASR (https://github.com/dkaraush/tinyasr):
//! a WAV on stdin, `{"text":"...","language":"ru"}` on stdout, then it ends.
//! Loading the ~40 MB model takes a fraction of a second, so nothing is kept
//! in memory between dictations. scripts/build-tinyasr.mjs builds it.
//!
//! --vad PATH  --lid PATH      speech and language detection models
//! --pack PATH CODES           a recognizer and the languages wanted from it
//!                             ("en,ru"); once per recognizer
//! --language CODE             the language, when it is already known

use std::io::{Read, Write};
use std::process::ExitCode;

const SELF_CHECK_ARG: &str = "--self-check";
const SELF_CHECK_TOKEN: &str = "accordagents-tinyasr ok";
const SAMPLE_RATE: u32 = 16_000;
const WAV_HEADER_BYTES: usize = 44;
/// Language detection reads the first 30 s of speech; a minute of sound is
/// enough to find them in.
const DETECT_SAMPLES: usize = 60 * SAMPLE_RATE as usize;
/// Beam width of the recognizer's full pass (its own default).
const BEAM: usize = 4;

struct Pack {
    path: String,
    languages: Vec<String>,
}

#[derive(Default)]
struct Args {
    vad: String,
    lid: String,
    language: Option<String>,
    packs: Vec<Pack>,
}

fn main() -> ExitCode {
    if std::env::args().nth(1).as_deref() == Some(SELF_CHECK_ARG) {
        println!("{SELF_CHECK_TOKEN}");
        return ExitCode::SUCCESS;
    }
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let args = parse_args(std::env::args().skip(1))?;
    let mut wav = Vec::new();
    std::io::stdin().read_to_end(&mut wav).map_err(|error| format!("reading the recording: {error}"))?;
    let audio = samples(&wav)?;
    drop(wav);
    let threads = performance_cores();

    let (text, language) = match pick_language(&args, &audio, threads)? {
        Some((pack, language)) => (transcribe(pack, &args.vad, &language, &audio, threads)?, Some(language)),
        None => (String::new(), None),
    };
    let language = language.map_or("null".to_string(), |code| json_string(&code));
    writeln!(std::io::stdout(), "{{\"text\":{},\"language\":{}}}", json_string(&text), language)
        .map_err(|error| format!("writing the text: {error}"))
}

fn parse_args(mut rest: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut args = Args::default();
    while let Some(name) = rest.next() {
        let mut value = || rest.next().ok_or(format!("{name} needs a value"));
        match name.as_str() {
            "--vad" => args.vad = value()?,
            "--lid" => args.lid = value()?,
            "--language" => args.language = Some(value()?),
            "--pack" => args.packs.push(Pack {
                path: value()?,
                languages: value()?.split(',').filter(|code| !code.is_empty()).map(str::to_string).collect(),
            }),
            _ => return Err(format!("unknown argument {name}")),
        }
    }
    if args.vad.is_empty() || args.lid.is_empty() || args.packs.iter().all(|pack| pack.languages.is_empty()) {
        return Err("--vad, --lid and --pack are needed".to_string());
    }
    Ok(args)
}

/// The language to recognize in and the pack that has it; None when there is
/// no speech. A known language outside the packs is detected again.
fn pick_language<'a>(args: &'a Args, audio: &[f32], threads: usize) -> Result<Option<(&'a Pack, String)>, String> {
    let pack_of = |code: &str| args.packs.iter().find(|pack| pack.languages.iter().any(|own| own == code));
    if let Some(known) = &args.language {
        if let Some(pack) = pack_of(known) {
            return Ok(Some((pack, known.clone())));
        }
    }
    let mut detector = tinyasr::lid::Model::from_file(&args.lid)?;
    detector.set_vad(&std::fs::read(&args.vad).map_err(|error| format!("{}: {error}", args.vad))?)?;
    detector.set_threads(threads);
    let candidates: Vec<&str> = args.packs.iter().flat_map(|pack| pack.languages.iter().map(String::as_str)).collect();
    let heard = detector.detect(&audio[..audio.len().min(DETECT_SAMPLES)], &candidates);
    Ok(heard.and_then(|(code, _)| pack_of(&code).map(|pack| (pack, code))))
}

fn transcribe(pack: &Pack, vad: &str, language: &str, audio: &[f32], threads: usize) -> Result<String, String> {
    let mut models = tinyasr::Models::load_file(&pack.path, vad)?;
    models.set_threads(threads);
    let mut transcription = tinyasr::Transcription::new(&models, language, BEAM)?;
    transcription.push(audio);
    transcription.finish();
    let mut text = String::new();
    for word in transcription.flatten() {
        // Chinese characters and the like come one by one, written together.
        if !word.join && !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
    Ok(text)
}

/// The samples of the 16 kHz mono 16-bit WAV the app records.
fn samples(wav: &[u8]) -> Result<Vec<f32>, String> {
    let number = |at: usize| u32::from_le_bytes([wav[at], wav[at + 1], wav[at + 2], wav[at + 3]]);
    if wav.len() < WAV_HEADER_BYTES || &wav[..4] != b"RIFF" || &wav[36..40] != b"data" || number(24) != SAMPLE_RATE {
        return Err("the recording is not in the expected format".to_string());
    }
    if number(40) as usize != wav.len() - WAV_HEADER_BYTES {
        return Err("the recording is incomplete".to_string());
    }
    Ok(wav[WAV_HEADER_BYTES..]
        .chunks_exact(2)
        .map(|sample| f32::from(i16::from_le_bytes([sample[0], sample[1]])) / 32_768.0)
        .collect())
}

fn json_string(text: &str) -> String {
    let mut out = String::from("\"");
    for character in text.chars() {
        match character {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            control if (control as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", control as u32)),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

/// The fast cores only: a step waits for its slowest thread, so sharing it
/// with an efficiency core makes it slower.
fn performance_cores() -> usize {
    unsafe extern "C" {
        fn sysctlbyname(name: *const i8, old: *mut i32, old_len: *mut usize, new: *const u8, new_len: usize) -> i32;
    }
    let mut cores = 0i32;
    let mut size = size_of::<i32>();
    let name = c"hw.perflevel0.physicalcpu".as_ptr().cast();
    // SAFETY: a valid C string, and an i32 with its size for the answer.
    let status = unsafe { sysctlbyname(name, &mut cores, &mut size, std::ptr::null(), 0) };
    if status == 0 && cores > 0 { cores as usize } else { 4 }
}
