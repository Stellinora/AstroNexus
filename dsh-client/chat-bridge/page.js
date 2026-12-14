/**
 * The page the person actually looks at: a message list and an input.
 *
 * Kept as one string with no build step on purpose. It is the smallest thing that can be judged
 * ("does chatting through the backend agent feel right?"), and a bundler would only add a step
 * between the decision and the evidence.
 *
 * @module @astronexus/dsh-client/chat-bridge/page
 */
export const CHAT_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>AstroNexus</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 15px/1.6 -apple-system, "Segoe UI", "Noto Sans SC", sans-serif; background: #fafafa; color: #1a1a1a; }
  @media (prefers-color-scheme: dark) { body { background: #16181d; color: #e6e6e6; } }
  main { max-width: 760px; margin: 0 auto; padding: 24px 16px 96px; }
  h1 { font-size: 15px; font-weight: 600; opacity: .55; margin: 0 0 20px; }
  .turn { margin: 14px 0; display: flex; gap: 10px; }
  .turn .who { flex: 0 0 44px; opacity: .45; font-size: 13px; padding-top: 2px; }
  .turn .what { white-space: pre-wrap; word-break: break-word; }
  .turn.user .what { font-weight: 500; }
  .pending { opacity: .5; }
  form { position: fixed; left: 0; right: 0; bottom: 0; backdrop-filter: blur(8px); background: color-mix(in srgb, Canvas 86%, transparent); border-top: 1px solid rgba(127,127,127,.25); }
  .bar { max-width: 760px; margin: 0 auto; padding: 12px 16px; display: flex; gap: 10px; }
  textarea { flex: 1; resize: none; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; font: inherit; min-height: 22px; max-height: 180px; }
  button { padding: 0 18px; border-radius: 10px; border: 0; background: #2f6feb; color: #fff; font: inherit; cursor: pointer; }
  button:disabled { opacity: .45; cursor: default; }
  .error { color: #c0392b; margin: 10px 0; }
</style>
</head>
<body>
<main>
  <h1>AstroNexus</h1>
  <div id="log"></div>
  <div id="error" class="error" hidden></div>
</main>
<form id="composer">
  <div class="bar">
    <textarea id="text" rows="1" placeholder="说点什么…（Enter 发送，Shift+Enter 换行）"></textarea>
    <button id="send" type="submit">发送</button>
  </div>
</form>
<script>
const log = document.getElementById("log");
const text = document.getElementById("text");
const send = document.getElementById("send");
const error = document.getElementById("error");
let cursor = 0;

function render(turn) {
  const row = document.createElement("div");
  row.className = "turn " + turn.role;
  const who = document.createElement("div");
  who.className = "who";
  who.textContent = turn.role === "user" ? "你" : turn.role === "assistant" ? "它" : "工具";
  const what = document.createElement("div");
  what.className = "what";
  what.textContent = turn.text;
  row.append(who, what);
  log.append(row);
  return row;
}

async function loadHistory() {
  const response = await fetch("history?sinceCursor=0");
  const data = await response.json();
  cursor = data.cursor || 0;
  log.textContent = "";
  for (const turn of data.turns || []) render(turn);
}

async function submit(message) {
  error.hidden = true;
  render({ role: "user", text: message });
  const thinking = render({ role: "assistant", text: "…" });
  thinking.classList.add("pending");
  send.disabled = true;
  try {
    const response = await fetch("send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message }),
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.error?.message || "发送失败");
    thinking.classList.remove("pending");
    thinking.querySelector(".what").textContent = data.answer;
    await loadHistory();
  } catch (failure) {
    thinking.remove();
    error.hidden = false;
    error.textContent = failure.message;
  } finally {
    send.disabled = false;
    text.focus();
  }
}

document.getElementById("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const message = text.value.trim();
  if (message === "") return;
  text.value = "";
  text.style.height = "auto";
  submit(message);
});
text.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    document.getElementById("composer").requestSubmit();
  }
});
text.addEventListener("input", () => {
  text.style.height = "auto";
  text.style.height = Math.min(text.scrollHeight, 180) + "px";
});
loadHistory();
</script>
</body>
</html>`;
