import assert from "node:assert/strict";
import test from "node:test";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ArtifactApproval, ChatParticipant } from "../../../shared/types";
import { ExternalLinkContext } from "../browser/external-link-context";
import { ArtifactSubject, subjectRepeatsName } from "./artifact-subject";
import { ArtifactsContext, type ArtifactsContextValue } from "./artifacts-context";
import { PaperLinks } from "./open-paper";

const PARTICIPANTS = [
  { id: "p-taylor", handle: "taylor", kind: "claude-code" },
  { id: "p-drew", handle: "drew", kind: "codex-cli" }
] as ChatParticipant[];

function approval(requiredSigners: string[], signedCurrent: string[]): ArtifactApproval {
  const state = requiredSigners.length === 0 ? "none-required"
    : signedCurrent.length === 0 ? "unsigned" : signedCurrent.length < requiredSigners.length ? "partially-signed" : "approved";
  return { state, requiredSigners, signedCurrent };
}

function render(props: Parameters<typeof ArtifactSubject>[0]): ReactTestRenderer {
  let renderer: ReactTestRenderer | undefined;
  act(() => { renderer = create(<TooltipProvider><ArtifactSubject participants={PARTICIPANTS} {...props} /></TooltipProvider>); });
  return renderer!;
}

const isPaperLink = (node: ReactTestInstance): boolean => typeof node.type === "string" && node.props["data-testid"] === "artifact-link";
const hasClass = (name: string) => (node: ReactTestInstance): boolean =>
  typeof node.type === "string" && typeof node.props.className === "string" && node.props.className.split(/\s+/).includes(name);
const textOf = (node: ReactTestInstance | string): string => typeof node === "string" ? node : node.children.map(textOf).join("");

function shown(renderer: ReactTestRenderer) {
  const sections = renderer.root.findAll(hasClass("artifact-subject"));
  if (sections.length === 0) return null;
  const section = sections[0]!;
  const one = (name: string) => section.findAll(hasClass(name))[0];
  return {
    label: one("artifact-subject-label") ? textOf(one("artifact-subject-label")!) : null,
    text: one("artifact-subject-text") ? textOf(one("artifact-subject-text")!) : null,
    pill: one("status-pill") ? textOf(one("status-pill")!) : null,
    complete: hasClass("is-complete")(section),
    pillComplete: Boolean(one("status-pill") && hasClass("is-complete")(one("status-pill")!)),
    onlySigners: section.findAll(hasClass("is-only-signers")).length > 0,
    chips: section.findAll(hasClass("member-chip")).map((chip) => [
      textOf(chip.findAll(hasClass("member-chip-name"))[0]!),
      hasClass("is-given")(chip) ? "signed" : hasClass("is-waiting")(chip) ? "waiting" : "",
      chip.findAll(hasClass("member-chip-check")).length
    ])
  };
}

test("the subject and who signs it stand under the document's header", () => {
  const partial = render({ name: "Review", subject: "PR #41 at abc123\n\n\nWhat breaks?", approval: approval(["taylor", "drew"], ["taylor"]) });
  assert.deepEqual(shown(partial), {
    label: "Subject", text: "PR #41 at abc123\nWhat breaks?", pill: "Signed 1/2", complete: false, pillComplete: false, onlySigners: false,
    chips: [["@taylor", "signed", 1], ["@drew", "waiting", 0]]
  });
  const done = shown(render({ name: "Review", subject: "PR #41", approval: approval(["taylor", "drew"], ["drew", "taylor"]) }));
  assert.equal(done?.pill, "Signed 2/2");
  assert.ok(done?.complete && done.pillComplete, "green once every signer has signed");

  let signed = 0;
  const waiting = render({ name: "Plan", approval: approval(["user"], []), sign: { version: 3, isBusy: false, onSign: () => { signed += 1; } } });
  const button = waiting.root.find((node) => node.type === "button");
  assert.deepEqual([textOf(button), button.props["aria-label"]], ["Sign", "Sign v3"]);
  act(() => button.props.onClick());
  assert.equal(signed, 1);
});

test("with no signers only the subject; a subject that repeats the name leaves the signers alone, or nothing", () => {
  assert.deepEqual(shown(render({ name: "Plan", subject: "What the release needs", approval: approval([], []) })), {
    label: "Subject", text: "What the release needs", pill: null, complete: false, pillComplete: false, onlySigners: false, chips: []
  });
  const repeated = shown(render({ name: "Release  plan", subject: " release plan ", approval: approval(["user"], []) }));
  assert.deepEqual(repeated, {
    label: null, text: null, pill: "Signed 0/1", complete: false, pillComplete: false, onlySigners: true, chips: [["User", "waiting", 0]]
  });
  assert.equal(shown(render({ name: "Plan", subject: "plan", approval: approval([], []) })), null);
  assert.equal(shown(render({ name: "Plan", approval: approval([], []) })), null);
  assert.equal(subjectRepeatsName("A\n b", "a b"), true);
});

test("a document the subject points to shows as its link with its current name, never as markup; one of another chat opens there", async () => {
  const opened: unknown[] = [];
  window.consensus = {
    artifactChat: async (id: string) => ({ ok: true, value: `chat of ${id}` }), openTaskChat: async (target: unknown) => opened.push(target) > 0
  } as unknown as typeof window.consensus;
  const artifacts = {
    byId: new Map([["plan-1", { id: "plan-1", name: "Pythia plan", approval: approval([], []) }]]),
    openArtifact: (artifactId: string) => opened.push(artifactId)
  } as unknown as ArtifactsContextValue;
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ArtifactsContext.Provider value={artifacts}>
          <PaperLinks>
            <ArtifactSubject participants={PARTICIPANTS} name="Accord" approval={approval([], [])}
              subject={"The plan\nContext: version 10 of [the plan](#artifact:plan-1), see **notes** and #artifact:other"} />
          </PaperLinks>
        </ArtifactsContext.Provider>
      </TooltipProvider>
    );
  });
  const text = shown(renderer!)?.text;
  assert.equal(text, "The plan\nContext: version 10 of Pythia plan, see **notes** and paper");
  assert.doesNotMatch(text ?? "", /#artifact|\]\(/);
  const links = renderer!.root.findAll(isPaperLink);
  assert.equal(links.length, 2);
  act(() => links[0]!.props.onClick());
  await act(async () => links[1]!.props.onClick());
  assert.deepEqual(opened, ["plan-1", { conversationId: "chat of other", artifactId: "other" }]);
});

test("while the document is edited its subject names the documents it points to but opens none, so the edit is not lost", () => {
  const opened: string[] = [];
  const artifacts = {
    byId: new Map([["plan-1", { id: "plan-1", name: "Pythia plan", approval: approval([], []) }]]),
    openArtifact: (artifactId: string) => opened.push(artifactId)
  } as unknown as ArtifactsContextValue;
  let renderer: ReactTestRenderer | undefined;
  act(() => {
    renderer = create(
      <TooltipProvider>
        <ArtifactsContext.Provider value={artifacts}>
          <ArtifactSubject participants={PARTICIPANTS} name="Accord" approval={approval([], [])} linksInert
            subject={"The plan\nContext: version 10 of [the plan](#artifact:plan-1)"} />
        </ArtifactsContext.Provider>
      </TooltipProvider>
    );
  });
  assert.equal(shown(renderer!)?.text, "The plan\nContext: version 10 of Pythia plan");
  const links = renderer!.root.findAll(isPaperLink);
  assert.equal(links.length, 1);
  assert.equal(links[0]!.type, "span");
  assert.equal(links[0]!.props.onClick, undefined);
  assert.deepEqual(opened, []);
});

test("a web address in the subject opens where a message's does, outside with Cmd; while the document is edited it is words", () => {
  const opened: Array<[string, string | undefined]> = [];
  const draw = (linksInert: boolean): ReactTestRenderer => {
    let renderer: ReactTestRenderer | undefined;
    act(() => {
      renderer = create(
        <ExternalLinkContext.Provider value={(url, where) => opened.push([url, where])}>
          <ArtifactSubject name="Accord" approval={approval([], [])} linksInert={linksInert}
            subject="Is it ready (https://example.com/pull/41)? See [the build](https://example.com/build)" />
        </ExternalLinkContext.Provider>
      );
    });
    return renderer!;
  };
  const text = "Is it ready (https://example.com/pull/41)? See the build";
  const live = draw(false);
  assert.equal(shown(live)?.text, text);
  const [address, build] = live.root.findAll(hasClass("external-link"));
  act(() => address!.props.onClick({ preventDefault: () => undefined }));
  act(() => build!.props.onClick({ preventDefault: () => undefined, metaKey: true }));
  assert.deepEqual(opened, [["https://example.com/pull/41", undefined], ["https://example.com/build", "outside"]]);
  const edited = draw(true);
  assert.equal(shown(edited)?.text, text);
  assert.equal(edited.root.findAll((node) => node.type === "a").length, 0);
});
