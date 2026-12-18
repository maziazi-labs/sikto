/**
 * Self-contained fallback SPA served by `:4321` when a built `@sikto/ui`
 * static bundle is not present. It talks to the same local HTTP/SSE API so
 * `npx sikto demo` stays functional end-to-end from a fresh checkout.
 */

export const FALLBACK_UI_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Sikto — Local Double-Billing Demo</title>
<style>
  :root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, sans-serif; }
  body { margin: 0; padding: 24px; background: #fafafa; color: #18181b; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  p.sub { margin: 0 0 18px; color: #71717a; font-size: 13px; }
  .row { display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-start; }
  .card { background: #fff; border: 1px solid #e4e4e7; border-radius: 10px; padding: 14px; margin-bottom: 14px; min-width: 260px; flex: 1; }
  .pill { display: inline-block; padding: 1px 7px; border-radius: 999px; background: #f4f4f5; font: 11px ui-monospace, monospace; }
  .tier1 { background: #dcfce7; color: #166534; } .tier2 { background: #fef9c3; color: #854d0e; } .tier3 { background: #fee2e2; color: #991b1b; }
  button { border: 1px solid #d4d4d8; background: #fff; border-radius: 7px; padding: 6px 10px; font-size: 12px; cursor: pointer; margin-right: 6px; }
  button.primary { background: #18181b; border-color: #18181b; color: #fff; }
  .step { border-top: 1px solid #f4f4f5; padding: 8px 0; font-size: 12px; }
  .diff-added { color: #15803d; } .diff-removed { color: #b91c1c; }
  .conflict { color: #b91c1c; }
  .error { color: #b91c1c; font-weight: 600; }
  code { font: 11px ui-monospace, monospace; }
</style>
</head>
<body>
<h1>Sikto — Double-Billing Incident</h1>
<p class="sub">Local HTTP + SSE on :4321 · zero API keys · deterministic showcase · MCP proxy tool <code>sikto_request_review</code></p>
<div class="row">
  <div class="card" style="max-width:320px;flex:0 0 300px">
    <h2 style="font-size:13px;margin-top:0">Business PR Inbox</h2>
    <div id="list">Loading…</div>
  </div>
  <div class="card" id="detail" style="min-width:420px">Loading…</div>
</div>
<script type="module">
const listEl = document.getElementById("list");
const detailEl = document.getElementById("detail");
let selectedId = new URLSearchParams(location.search).get("changeset") || "cs_double_billing_demo";
let current = null;
const tierClass = (t) => t === "REVERSIBLE" ? "tier1" : t === "NATIVE_DRAFT" ? "tier2" : "tier3";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
async function api(path, init) {
  const res = await fetch(path, init);
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(data && data.error ? data.error : \`HTTP \${res.status}\`);
  return data;
}
async function loadList() {
  try {
    const items = await api("/api/changesets");
    listEl.innerHTML = items.length ? items.map((item) => \`
      <div class="step" data-id="\${esc(item.changeSetId)}">
        <a href="?changeset=\${encodeURIComponent(item.changeSetId)}" style="font-weight:600;text-decoration:none;color:inherit">\${esc(item.title)}</a><br/>
        <span class="pill">\${esc(item.status)}</span> <span class="pill">v\${esc(item.revision)}</span> <span class="pill">\${esc(item.kind)}</span>
      </div>\`).join("") : "<p>No change sets yet.</p>";
    listEl.querySelectorAll("[data-id]").forEach((row) => row.addEventListener("click", (ev) => {
      ev.preventDefault(); selectedId = row.dataset.id; history.replaceState(null, "", "?changeset=" + encodeURIComponent(selectedId)); loadDetail();
    }));
  } catch (e) { listEl.innerHTML = \`<p class="error">\${esc(e.message)}</p>\`; }
}
function diffHtml(entries) {
  if (!entries || entries.length === 0) return "";
  return \`<div class="card"><h3 style="font-size:12px;margin-top:0">Semantic diff</h3>\` + entries.map((entry) => \`
    <div><code>\${esc(entry.path)}</code>: <span class="diff-removed">- \${esc(JSON.stringify(entry.before))}</span> → <span class="diff-added">+ \${esc(JSON.stringify(entry.after))}</span></div>\`).join("") + "</div>";
}
async function loadDetail() {
  try {
    const b = await api(\`/api/changesets/\${encodeURIComponent(selectedId)}\`);
    current = b;
    const cs = b.changeSet;
    const conflicts = b.conflicts || [];
    const result = cs.recoveryPr ? \`<div class="card conflict"><strong>Recovery PR:</strong> \${esc(cs.recoveryPr.title)}<br/><a href="\${esc(cs.recoveryPr.sentryIssueUrl)}" target="_blank" rel="noreferrer">Sentry issue</a> · <code>\${esc(cs.recoveryPr.sentryEventId)}</code></div>\` : "";
    const revert = cs.revertPr ? \`<div class="card"><strong>Revert PR available:</strong> \${esc(cs.revertPr.title)} <button id="revert-btn">Materialize Revert PR</button></div>\` : "";
    const emails = cs.sentEmails && cs.sentEmails.length ? \`<div class="card"><strong>Sent emails:</strong> \${cs.sentEmails.map((e) => \`\${esc(e.to)} — \${esc(e.body)}\`).join("; ")}</div>\` : "";
    detailEl.innerHTML = \`
      <h2 style="font-size:15px;margin-top:0">\${esc(cs.title)}</h2>
      <div style="margin-bottom:10px">
        <span class="pill">\${esc(cs.status)}</span> <span class="pill">v\${esc(cs.revision)}</span>
        <span class="pill">\${esc(cs.planHash.slice(0, 16))}…</span> <span class="pill">\${esc(cs.targetEnvironment)}</span>
      </div>
      <div style="margin-bottom:12px">
        <button id="merge-btn" class="primary">Merge</button>
        <button id="drift-btn">\${cs.simulatedDrift ? "Disable" : "Enable"} simulated drift</button>
        <button id="fail-btn">\${cs.simulatedFailureStepKey ? "Clear" : "Simulate"} step_3 failure</button>
      </div>
      \${result}\${revert}\${emails}
      \${conflicts.length ? \`<div class="card conflict"><strong>3-Way Business Merge Conflict</strong>\${conflicts.map((c) => \`<div>\${esc(c.field)}: snapshot \${esc(c.snapshotAgentValue)} · production \${esc(c.productionValue)} · plan \${esc(c.agentPlanValue)}</div>\`).join("")}</div>\` : ""}
      \${diffHtml(b.diff)}
      <div class="card"><h3 style="font-size:12px;margin-top:0">Commit DAG</h3>\${b.steps.map((s) => \`
        <div class="step" data-step="\${esc(s.stepKey)}">
          <strong>\${esc(s.stepKey)}</strong> \${esc(s.connector)}.\${esc(s.action)}
          <span class="pill">\${esc(s.status)}</span> <span class="pill \${tierClass(s.reversibilityTier)}">\${esc(s.reversibilityTier)}</span>
          \${s.symbolicHandle ? \`<div><code>\${esc(s.symbolicHandle)}</code>\${s.productionResourceId ? \` → <code>\${esc(s.productionResourceId)}</code>\` : ""}</div>\` : ""}
          \${s.errorSummary ? \`<div class="error">\${esc(s.errorSummary)} · \${esc(s.sentryEventId)}</div>\` : ""}
        </div>\`).join("")}</div>\`;
    const merge = async (fn) => { try { await fn(); await loadDetail(); await loadList(); } catch (e) { alert(e.message); } };
    document.getElementById("merge-btn").addEventListener("click", () => merge(() => api(\`/api/changesets/\${encodeURIComponent(selectedId)}/merge\`, { method: "POST", headers: {"content-type":"application/json"}, body: "{}" })));
    document.getElementById("drift-btn").addEventListener("click", () => merge(() => api("/api/demo/toggle-drift", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ changeSetId: selectedId }) })));
    document.getElementById("fail-btn").addEventListener("click", () => merge(() => api("/api/demo/toggle-drift", { method: "POST", headers: {"content-type":"application/json"}, body: JSON.stringify({ changeSetId: selectedId, simulatedFailureStepKey: cs.simulatedFailureStepKey ? null : "step_3" }) })));
    const revertBtn = document.getElementById("revert-btn");
    if (revertBtn) revertBtn.addEventListener("click", () => merge(() => api(\`/api/changesets/\${encodeURIComponent(selectedId)}/revert\`, { method: "POST", headers: {"content-type":"application/json"}, body: "{}" })));
  } catch (e) { detailEl.innerHTML = \`<p class="error">\${esc(e.message)}</p>\`; }
}
const events = new EventSource("/api/events");
let refreshTimer;
const scheduleRefresh = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => { loadList(); loadDetail(); }, 150); };
for (const type of ["STEP_STATUS","CHANGESET_STATUS","HANDLE_RESOLVED","CONFLICT","AUDIT_APPENDED"]) events.addEventListener(type, scheduleRefresh);
loadList(); loadDetail();
</script>
</body>
</html>`;
