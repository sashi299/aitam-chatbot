document.addEventListener("DOMContentLoaded", function () {
  var openBtn = document.getElementById("open-assistant-btn");
  if (openBtn) {
    openBtn.addEventListener("click", function () {
      if (window.AITAMChat) window.AITAMChat.open();
    });
  }
  document.querySelectorAll("#quick-questions .q-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var q = btn.getAttribute("data-q");
      if (window.AITAMChat && q) window.AITAMChat.ask(q);
    });
  });
});
