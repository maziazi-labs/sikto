// Generated from design/app.figcraft by scripts/build-design-html.mjs. Do not edit by hand.
// Lets a reader click through the screens. Not part of the design.
document.addEventListener("click", (event) => {
  const target = event.target.closest("[data-goto]");
  if (target) location.href = target.dataset.goto.split(" ")[0];
});
