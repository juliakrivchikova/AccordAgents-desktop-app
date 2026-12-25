/** New chat: the first message, its pictures, the project, and who takes it (members, or the main session's provider, model and effort). */
export function newChat(page, { shows }) {
  page.teach({
    picker: (see) => see.all(".new-chat-picker")[0],
    offer: (see, name) => see.all("#new-chat-mention-menu .mobile-mention-option").find((node) => see.words(node.querySelector("strong") || node) === name),
    pickerRow: (see, label) => see.all(".new-chat-option", see.picker()).find((row) => see.words(row.querySelector("strong")) === label || see.words(row) === label)
  });

  return {
    newChat: {
      canStart: () => page.run((see) => Boolean(see.one("#new-chat-button"))),
      /** From the bar under the chats or under a chat. */
      async open() {
        await page.tap((see) => see.one("#new-chat-button"));
        await shows("new chat");
      },
      /** The screen as it stands: `note` above the card, the text, `project`, `members` or `model` as their chips say, whether it `canGo`. */
      read: () => page.run((see) => (see.one("#new-chat-screen") ? {
        note: see.words(see.one("#new-chat-note")), words: see.one("#new-chat-input").value, project: see.words(see.one("#new-chat-project-label")),
        ...(see.one("#new-chat-members-button") ? { members: see.name(see.one("#new-chat-members-button")) } : {}),
        ...(see.one("#new-chat-model-button") ? { model: see.words(see.one("#new-chat-model-label")), provider: see.provider(see.one("#new-chat-model-label")) } : {}),
        attached: see.all("#new-chat-attachments .composer-attachment-chip").length, offers: see.all("#new-chat-mention-menu .mobile-mention-option").map((node) => see.words(node.querySelector("strong") || node)),
        canGo: !see.one("#new-chat-start").disabled
      } : undefined)),
      type: (text) => page.write(text, (see) => see.one("#new-chat-input")),
      pick: (offer) => page.tap((see, name) => see.all("#new-chat-mention-menu .mobile-mention-option").find((node) => see.words(node.querySelector("strong") || node) === name), offer),
      attach: (...files) => page.pickFiles(files, (see) => see.one("#new-chat-attach")),
      takeOff: (name) => page.tap((see, file) => see.control(`Remove ${file}`, document.querySelector("#new-chat-attachments")), name),
      start: () => page.tap((see) => see.one("#new-chat-start")),
      openProjects: () => page.tap((see) => see.one("#new-chat-project")),
      openMembers: () => page.tap((see) => see.one("#new-chat-members-button")),
      openModel: () => page.tap((see) => see.one("#new-chat-model-button")),
      /** What the opened list offers, under its headings where it has them; undefined while none is open. */
      choices: () => page.run((see) => {
        const picker = see.picker();
        let under = "";
        return picker && see.all(".members-sheet-section, .new-chat-option", picker).flatMap((node) => {
          if (node.matches(".members-sheet-section")) { under = see.words(node); return []; }
          return [{ ...(under ? { under } : {}), label: see.words(node.querySelector("strong") || node), about: see.all(".members-sheet-role, .members-sheet-location", node).map((part) => see.words(part)).join(" "), chosen: node.getAttribute("aria-pressed") === "true", off: node.getAttribute("aria-disabled") === "true" || node.dataset.unavailable === "1" }];
        });
      }),
      choose: (label) => page.tap((see, name) => see.pickerRow(name), label),
      closeChoices: () => page.tap((see) => see.one(".members-sheet-close", see.picker())),
      /** What it asks before it takes a choice that matters, and the answers with what each does; undefined while it asks nothing. */
      question: () => page.run((see) => {
        const box = see.one(".new-chat-confirm");
        return box && {
          title: see.words(box.querySelector(".new-chat-confirm-title")), body: see.words(box.querySelector(".new-chat-confirm-body")),
          answers: see.all(".new-chat-confirm-action", box).map((node) => ({ label: see.words(node.querySelector("span")), about: see.words(see.one(".new-chat-confirm-detail", node)) }))
        };
      }),
      answer: (label) => page.tap((see, name) => see.all(".new-chat-confirm-action").find((node) => see.words(node.querySelector("span")) === name), label),
      /** Whether the text field has the keyboard. */
      writing: () => page.run((see) => document.activeElement === see.one("#new-chat-input")),
      /** Whether a finger would find this member among the offered ones without scrolling to it. */
      offerInSight: (name) => page.run((see, handle) => {
        const node = see.offer(handle);
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }, name),
      /** Drags the list of offered members by this one, up by a negative number of points. */
      async dragOffers(name, points) {
        await page.touch(await page.locate((see, handle) => see.offer(handle), name), { move: { y: points } });
      }
    }
  };
}
