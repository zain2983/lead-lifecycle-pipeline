// A STAND-IN for Typeform's embed script, for the broken-install scenario. It is not Typeform: nothing
// leaves the page, and a "submission" is only kept in `window.fakeTypeformSubmissions` for the browser test.
//
// It copies three behaviours of the real library (github.com/Typeform/embed): `data-tf-hidden` is read once,
// when the embed is built; its pairs are split at commas (`\,` is a comma); and `data-tf-loaded="true"`
// marks a built embed, which `window.tf.load()` leaves alone.
(() => {
  const submissions = [];
  window.fakeTypeformSubmissions = submissions;

  function readHidden(text) {
    const placeholder = "%ESCAPED_COMMA%";
    return Object.fromEntries(
      (text || "")
        .replace(/\\,/g, placeholder)
        .split(",")
        .filter(Boolean)
        .map((pair) => pair.replace(placeholder, ",").match(/^([^=]+)=(.*)$/))
        .filter(Boolean)
        .map((match) => [match[1].trim(), match[2]]),
    );
  }

  const FORM = `<!doctype html><meta charset="utf-8">
    <style>body{font:14px system-ui}label{display:block;margin:8px 0}</style>
    <p>Stand-in for an embedded Typeform. Nothing is sent to Typeform.</p>
    <form>
      <label>First name <input name="first_name" required></label>
      <label>Email <input name="email" type="email" required></label>
      <button type="submit">Submit</button>
    </form>`;

  function build(element) {
    const hidden = readHidden(element.getAttribute("data-tf-hidden"));
    const formId = element.getAttribute("data-tf-widget");
    const landedAt = new Date().toISOString();
    const frame = document.createElement("iframe");
    frame.title = "Typeform stand-in";
    frame.style.cssText = "width:100%;height:220px;border:1px solid #999";
    frame.addEventListener("load", () => {
      const inside = frame.contentDocument;
      inside.querySelector("form").addEventListener("submit", (event) => {
        event.preventDefault();
        const answers = Object.fromEntries(new frame.contentWindow.FormData(event.target));
        const responseId = crypto.randomUUID().replaceAll("-", "");
        submissions.push({ formId, responseId, hidden, answers, landedAt });
        inside.body.textContent = "Thank you. (A stand-in: nothing was sent.)";
        window[element.getAttribute("data-tf-on-submit")]?.({ formId, responseId });
      });
    });
    frame.srcdoc = FORM;
    element.replaceChildren(frame);
    element.setAttribute("data-tf-loaded", "true");
  }

  function load() {
    for (const element of document.querySelectorAll("[data-tf-widget]")) {
      if (element.getAttribute("data-tf-loaded") !== "true") build(element);
    }
  }

  window.tf = { load };
  load();
})();
