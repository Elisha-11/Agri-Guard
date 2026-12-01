/**
 * One request in the agrovet inbox, with the reply form. The form keeps its
 * `client_id` until the reply is accepted, so pressing Send again after a lost
 * connection cannot send it twice.
 */

import { t } from "../i18n.js";
import { esc, bindBack } from "../ui.js";
import { go, back, replace } from "../router.js";
import { buildReply, inbox, validPrice } from "../agrovet-inbox.js";
import { avBack, statusChip, diagnosisLabel } from "./agrovet-ui.js";
import { replyCard } from "./request-detail.js";

function field(id, label, control) {
  return `
    <label class="ag-field" for="${id}">
      <span class="ag-field__label">${esc(label)}</span>
      ${control}
    </label>`;
}

/** @param {{clientId?: string}} [params] @param {{item?: object|null}} [view] */
export function render(params = {}, view = {}) {
  const item = view.item !== undefined ? view.item : inbox.find(params.clientId);
  if (!item) return "";

  const diagnosis = diagnosisLabel(item.class_id, item.prediction_status);
  const lines = [
    t("request.yourCrop", { crop: item.crop }),
    diagnosis ? t("request.yourDiagnosis", { name: diagnosis }) : "",
    item.district ? t("request.yourDistrict", { district: item.district }) : "",
    item.description,
  ].filter(Boolean);

  return `
    <section class="ag-screen ag-av">
      <div class="ag-av__detail">
        <div class="ag-av__nav">${avBack()}</div>
        <h1 class="ag-av__title">${esc(t("inbox.requestTitle"))}</h1>
        <div>${statusChip(item.status, { large: true })}</div>

        <article class="ag-av-box ag-av-card-block">
          ${lines.map((line) => `<p class="ag-av-card-block__line">${esc(line)}</p>`).join("")}
          ${
            item.farmer_phone
              ? `<a class="ag-feedback__btn ag-inbox__call" href="tel:${esc(
                  item.farmer_phone,
                )}">${esc(t("inbox.call", { phone: item.farmer_phone }))}</a>`
              : `<p class="ag-av-card-block__line">${esc(t("inbox.noPhone"))}</p>`
          }
          <div id="ag-inbox-photo"></div>
        </article>

        ${item.messages
          .map(
            (message) => `
              <p class="ag-av-box ag-av-card-block ag-av-card-block__line"><strong>${esc(
                t(message.sender === "farmer" ? "inbox.farmerWrote" : "inbox.shopWrote"),
              )}</strong> ${esc(message.text)}</p>`,
          )
          .join("")}
        ${item.replies.map(replyCard).join("")}

        <form id="ag-reply" novalidate>
          <h2 class="ag-av__subtitle">${esc(t("inbox.replyTitle"))}</h2>
          ${field(
            "ag-stock",
            t("inbox.stock"),
            `<select id="ag-stock" class="ag-field__input">
              <option value="">${esc(t("inbox.stockUnknown"))}</option>
              <option value="yes">${esc(t("reply.inStock"))}</option>
              <option value="no">${esc(t("reply.outOfStock"))}</option>
            </select>`,
          )}
          ${field(
            "ag-product",
            t("inbox.product"),
            `<input id="ag-product" class="ag-field__input" maxlength="80" />`,
          )}
          ${field(
            "ag-price",
            t("inbox.price"),
            `<input id="ag-price" class="ag-field__input" inputmode="decimal" maxlength="10" />`,
          )}
          <label class="ag-inbox__visit">
            <input type="checkbox" id="ag-visit" /> <span>${esc(t("inbox.visit"))}</span>
          </label>
          ${field(
            "ag-text",
            t("inbox.text"),
            `<textarea id="ag-text" class="ag-field__input" rows="4" maxlength="1000"></textarea>`,
          )}
          <p class="ag-error" id="ag-error" role="alert"></p>
          <button type="submit" class="ag-btn" id="ag-send">${esc(t("inbox.send"))}</button>
        </form>
      </div>
    </section>
  `;
}

export function mount(root, params = {}) {
  const { clientId } = params;
  const item = inbox.find(clientId);
  if (!item) {
    replace("/inbox");
    return null;
  }
  bindBack(root, () => back("/inbox"));
  inbox.markSeen(clientId);

  let live = true;
  let photo = null;
  if (item.has_photo) {
    inbox.photoUrl(clientId).then((url) => {
      if (!url) return;
      if (!live) {
        URL.revokeObjectURL(url);
        return;
      }
      photo = url;
      const img = document.createElement("img");
      img.className = "ag-inbox__photo";
      img.alt = t("inbox.photoAlt");
      img.src = url;
      root.querySelector("#ag-inbox-photo").append(img);
    });
  }

  const value = (id) => root.querySelector(id).value;
  const error = root.querySelector("#ag-error");
  const send = root.querySelector("#ag-send");
  const replyId = crypto.randomUUID();

  root.querySelector("#ag-reply").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (send.disabled) return;
    error.textContent = "";

    if (!validPrice(value("#ag-price"))) {
      error.textContent = t("inbox.badPrice");
      return;
    }
    const reply = buildReply({
      clientId: replyId,
      stock: value("#ag-stock"),
      product: value("#ag-product"),
      price: value("#ag-price"),
      visit: root.querySelector("#ag-visit").checked,
      text: value("#ag-text"),
    });
    if (!reply) {
      error.textContent = t("inbox.emptyReply");
      return;
    }

    send.disabled = true;
    const problem = await inbox.reply(clientId, reply);
    if (!live) return;
    send.disabled = false;
    if (problem) error.textContent = t(`inbox.problem.${problem}`);
    else go("/inbox-request", { clientId });
  });

  return () => {
    live = false;
    if (photo) URL.revokeObjectURL(photo);
  };
}
