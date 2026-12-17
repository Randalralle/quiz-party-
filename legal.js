// Füllt die Angaben aus config.js in Impressum, Datenschutz und Verkaufsseite ein
(function () {
  const C = window.QUIZ_CONFIG || {}, O = C.owner || {};
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  document.querySelectorAll("[data-o]").forEach(el => {
    const v = String(O[el.dataset.o] || "").trim();
    if (v) el.innerHTML = el.dataset.o === "email" ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : esc(v);
    else if (el.dataset.opt) el.closest("[data-row]") ? el.closest("[data-row]").remove() : el.remove();
    else el.innerHTML = '<span class="miss">[in config.js eintragen: ' + el.dataset.o + ']</span>';
  });
  document.querySelectorAll("[data-price]").forEach(el => { el.textContent = C.price || ""; });
  document.querySelectorAll("[data-donate]").forEach(el => {
    const u = String(C.donateUrl || "");
    if (/^https:\/\/(www\.)?paypal\.(me|com)\//.test(u)) el.href = u; else (el.closest("[data-row]") || el).remove();
  });
  document.querySelectorAll("[data-shop]").forEach(el => {
    if (/^https:\/\//.test(C.shopUrl || "")) el.href = C.shopUrl; else { el.removeAttribute("href"); el.textContent = "Bald erhältlich"; el.style.opacity = ".6"; }
  });
})();
