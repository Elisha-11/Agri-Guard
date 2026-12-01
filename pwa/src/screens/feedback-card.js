/**
 * "Was this right?" on a result (contract POST /feedback/). The answer is
 * queued like everything else and remembered on the saved check, so it is
 * asked once.
 */

import { t } from "../i18n.js";
import { esc } from "../ui.js";
import { displayName } from "../disease.js";
import { loadModel } from "../inference/model.js";
import { updateHistoryEntry } from "../state.js";
import { sync } from "../sync.js";

export function feedbackCard(entry) {
  if (!entry?.clientId) return "";
  if (entry.feedback) return `<p class="ag-feedback__done">${esc(t("feedback.thanks"))}</p>`;
  return `
    <div class="ag-feedback" id="ag-feedback">
      <p class="ag-feedback__question">${esc(t("feedback.question"))}</p>
      <div class="ag-feedback__row">
        <button type="button" class="ag-feedback__btn" data-answer="yes">${esc(
          t("feedback.yes"),
        )}</button>
        <button type="button" class="ag-feedback__btn" data-answer="no">${esc(
          t("feedback.no"),
        )}</button>
      </div>
    </div>`;
}

export function bindFeedback(root, entry) {
  const card = root.querySelector("#ag-feedback");
  if (!card) return;

  const send = async (wasCorrect, correctedClassId = null) => {
    card.querySelectorAll("button").forEach((button) => (button.disabled = true));
    const sent = sync.addFeedback({
      diagnosisClientId: entry.clientId,
      wasCorrect,
      correctedClassId,
    });
    updateHistoryEntry(entry.clientId, { feedback: wasCorrect ? "correct" : "wrong" });
    card.outerHTML = `<p class="ag-feedback__done" role="status">${esc(t("feedback.thanks"))}</p>`;
    await sent.catch((error) => console.error("Feedback not queued:", error));
  };

  const askWhat = () => {
    card.innerHTML = `
      <label class="ag-field" for="ag-corrected">
        <span class="ag-field__label">${esc(t("feedback.what"))}</span>
        <select id="ag-corrected" class="ag-field__input">
          <option value="">${esc(t("feedback.unknown"))}</option>
        </select>
      </label>
      <button type="button" class="ag-feedback__btn" id="ag-feedback-send">${esc(
        t("feedback.send"),
      )}</button>`;
    card
      .querySelector("#ag-feedback-send")
      .addEventListener("click", () => send(false, card.querySelector("#ag-corrected").value));

    // Filled in when the class list is there: the model may still be downloading.
    const crop = entry.classId.split("__")[0];
    loadModel()
      .then(({ labels }) => {
        const options = labels.classes
          .filter((item) => item.id.startsWith(`${crop}__`) && item.id !== entry.classId)
          .map((item) => `<option value="${esc(item.id)}">${esc(displayName(item.id))}</option>`);
        card.querySelector("#ag-corrected")?.insertAdjacentHTML("beforeend", options.join(""));
      })
      .catch(() => {}); // offline with no model: "I do not know" can still be sent
  };

  card.querySelector('[data-answer="yes"]').addEventListener("click", () => send(true));
  card.querySelector('[data-answer="no"]').addEventListener("click", askWhat);
}
