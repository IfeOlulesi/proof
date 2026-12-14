// Authored once: loaded as a classic browser script and as CommonJS by report.mjs.
// Output is static HTML. No script or network resource is needed to inspect a saved report.
(function () {
  // The CLI and browser use this same bounded raster-header validation.
  function evidenceImageType(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length > 2 * 2 ** 20) throw new Error('Screenshot size limit is 2 MiB');
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let mime, width = 0, height = 0;
    if (bytes.length >= 24 && [137,80,78,71,13,10,26,10].every((b, i) => bytes[i] === b) && [73,72,68,82].every((b, i) => bytes[i + 12] === b)) {
      mime = 'png'; width = data.getUint32(16); height = data.getUint32(20);
    } else if (bytes[0] === 255 && bytes[1] === 216) {
      mime = 'jpeg';
      for (let i = 2; i + 9 < bytes.length;) {
        if (bytes[i] !== 255) break;
        const marker = bytes[i + 1], length = data.getUint16(i + 2);
        if (length < 2 || i + 2 + length > bytes.length) break;
        if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)) { height = data.getUint16(i + 5); width = data.getUint16(i + 7); break; }
        i += length + 2;
      }
    }
    if (!mime || !width || !height) throw new Error('Screenshot must have a valid PNG or JPEG raster header');
    if (width * height > 20e6) throw new Error('Screenshot pixel limit is 20 million');
    return { mime, width, height };
  }
  function renderEvidenceReport(snapshot, attachments = []) {
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.sources)) throw new Error('Unsupported evidence snapshot');
    const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const text = value => esc(String(value ?? '').slice(0, 160));
    const statuses = new Set(['passed', 'failed', 'cached', 'not-run', 'timed-out', 'interrupted', 'unknown', 'incomplete', 'completed-unknown', 'recorded', 'pass', 'fail', 'block', 'gaveUp', 'askedUser', 'commitAllowed', 'commitBlocked', 'clean']);
    const status = value => statuses.has(value) ? value : 'unknown';
    const date = value => typeof value === 'number' && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : 'Unavailable';
    const duration = d => d && Number.isFinite(d.ms) && d.ms >= 0 ? `${d.ms} ms (${d.provenance === 'measured' ? 'measured' : 'inferred'})` : 'Duration unavailable';
    const identity = (value, prefix) => new RegExp(`^${prefix}-[a-f0-9]{1,64}$`).test(value || '') ? value : `${prefix}-unavailable`;
    const facts = input => {
      const out = {};
      if (!input || typeof input !== 'object') return out;
      if (input.status != null) out.status = status(input.status);
      if (['stop', 'commit', 'background', 'manual', 'run', 'unknown'].includes(input.mode)) out.mode = input.mode;
      if (input.outcome != null) out.outcome = status(input.outcome);
      if (input.duration) out.duration = duration(input.duration);
      if (/^[a-f0-9]{7,64}$/.test(input.sha || '')) out.sha = input.sha;
      const c = input.codeState;
      if (c) {
        out.codeState = { kind: ['content', 'edit-count'].includes(c.kind) ? c.kind : 'unknown' };
        if (c.kind === 'content' && /^git-write-tree-v1-sha(1|256)$/.test(c.algorithm || '') && /^[a-f0-9]{40,64}$/.test(c.value || '')) Object.assign(out.codeState, { algorithm: c.algorithm, value: c.value });
      }
      return out;
    };
    if (!Array.isArray(attachments) || attachments.length > 4) throw new Error('Attachment limit exceeded');
    let attachmentBytes = 0;
    for (const a of attachments) {
      if (typeof a?.data !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(a.data) || a.data.length > 3 * 2 ** 20) throw new Error('Invalid report attachment');
      attachmentBytes += a.data.length;
    }
    // Base64 expands four 2 MiB files to about 10.67 MiB; the whole report remains capped at 12 MiB.
    if (attachmentBytes > 11 * 2 ** 20) throw new Error('Attachment total limit exceeded');
    const nodes = snapshot.nodes.slice(-300), ids = new Set(nodes.map(n => n.id));
    const sourceIds = new Set(nodes.map(n => n.source));
    const sources = snapshot.sources.filter(s => sourceIds.has(s.id)).slice(-300);
    const partial = snapshot.completeness?.partial || snapshot.nodes.length > 300;
    const relations = new Set(['observed-order', 'changed-code', 'possible-flake']);
    const links = (Array.isArray(snapshot.links) ? snapshot.links : []).filter(l => ids.has(l.from) && ids.has(l.to) && relations.has(l.relationship)).slice(-600);
    const notes = new Set(['ledger-byte-limit', 'ledger-record-limit', 'malformed-ledger-records', 'malformed-check-records', 'ledger-unavailable', 'identity-unavailable', 'unscoped-tools', 'unscoped-commits', 'node-limit', 'no-recorded-evidence', 'session-byte-limit', 'malformed-session-records']);
    const reasons = (snapshot.completeness?.reasons || []).filter(r => notes.has(r));
    const sourceKind = s => ['ledger', 'session-tool', 'session-commit'].includes(s.kind) ? s.kind : 'unknown';
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; connect-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Proof evidence report</title><style>
*{box-sizing:border-box}body{margin:0;background:#f7f7f8;color:#202024;font:15px/1.5 system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:32px 24px}h1{font-size:28px;margin:4px 0 12px}h2{font-size:19px;margin:0 0 12px}.muted,small{color:#62626b}section{background:white;border:1px solid #dddde2;border-radius:10px;padding:20px;margin:20px 0;min-width:0}.notice{padding:12px;border:1px dashed #aaa;border-radius:6px}ol.graph{display:flex;align-items:stretch;gap:16px;list-style:none;padding:0;flex-wrap:wrap}.graph li{flex:1 1 170px;min-width:0}.graph a{display:block;height:100%;border:1px solid #bdbdc5;border-radius:6px;padding:14px;color:inherit;text-decoration:none;overflow-wrap:anywhere}.graph a:hover,.graph a:focus-visible{outline:2px solid #555;outline-offset:2px}.graph small{display:block}.status{display:inline-block;padding:2px 7px;border:1px solid #aaa;border-radius:4px;font-size:12px}.failed,.block,.timed-out,.interrupted{border-color:#b34b4b}.passed,.pass{border-color:#427c58}table{border-collapse:collapse;width:100%;table-layout:fixed}th,td{text-align:left;vertical-align:top;border-bottom:1px solid #eee;padding:9px 7px;overflow-wrap:anywhere}th{font-size:13px}details{border-top:1px solid #ddd;padding:12px 0;scroll-margin:16px}summary{cursor:pointer;font-weight:600;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px}.links{font-size:13px}.links a{color:inherit}figure{margin:16px 0}img{max-width:100%;height:auto;border:1px solid #ddd}figcaption{color:#62626b;font-size:13px}.meta{overflow-wrap:anywhere}a:focus-visible,summary:focus-visible{outline:3px solid #555;outline-offset:3px}@media(max-width:600px){main{padding:20px 12px}section{padding:14px}ol.graph{display:grid;grid-template-columns:minmax(0,1fr)}table{font-size:12px}}@media print{body{background:white}main{max-width:none;padding:0}section,figure{break-inside:avoid}a{color:inherit}}
</style><main><header><small>proof / captured evidence</small><h1>Evidence report</h1><p class="meta">${text(identity(snapshot.session?.id, 'session'))} · ${text(['claude','codex','opencode','gemini','cursor','grok','antigravity'].includes(snapshot.session?.agent) ? snapshot.session.agent : 'unknown')} · ${text(identity(snapshot.session?.project, 'project'))}</p><p>Captured ${text(date(snapshot.capturedAt))}. This is a snapshot, not a live feed.</p><p class="muted">Imported source records. Client/model execution is not verified by this report.</p></header>
${snapshot.origin === 'scripted-fixture' ? '<p class="notice"><strong>Scripted fixture</strong>. No Codex client or model run is represented by these sample records.</p>' : ''}
${partial ? `<p class="notice"><strong>Partial evidence</strong> · ${text(reasons.join(', ') || 'Some records unavailable')}. Omitted nodes: ${Number.isSafeInteger(snapshot.completeness?.omitted) ? snapshot.completeness.omitted : 0}.</p>` : ''}
<section><h2>Recorded sequence</h2><p class="muted">Nodes are in timestamp order. Order alone does not establish causation. Gate permission is separate from an observed commit record.</p>${nodes.length ? `<ol class="graph">${nodes.map(n => `<li><a href="#event-${esc(n.id)}"><small>${text(date(n.t))}</small><strong>${text(n.label)}</strong><br><span class="status ${esc(status(n.status))}">${text(status(n.status))}</span><small>${text(duration(n.duration))}</small></a></li>`).join('')}</ol>` : '<p>No recorded evidence is available.</p>'}</section>
<section><h2>Relationships</h2><p class="muted">Changed-code and possible-flake labels require compatible recorded content fingerprints. Missing or incompatible provenance remains unknown.</p><ul class="links">${links.map(l => `<li><a href="#event-${esc(l.from)}">From event</a> → <a href="#event-${esc(l.to)}">to event</a>: ${text(l.relationship)}</li>`).join('') || '<li>No verified relationship available.</li>'}</ul></section>
<section><h2>Event table</h2><table><thead><tr><th>Time</th><th>Event</th><th>Result</th><th>Source</th></tr></thead><tbody>${nodes.map(n => `<tr><td>${text(date(n.t))}</td><td><a href="#event-${esc(n.id)}">${text(n.label)}</a></td><td>${text(status(n.status))}</td><td>${text(n.source)}</td></tr>`).join('')}</tbody></table></section>
<section><h2>Source facts</h2>${nodes.map(n => { const s = sources.find(s => s.id === n.source); return `<details id="event-${esc(n.id)}"><summary>${text(n.label)} · ${text(status(n.status))}</summary><p>${text(n.source)} · ${text(sourceKind(s || {}))} · record ${Number.isSafeInteger(s?.record) ? s.record : 'unavailable'}</p><pre>${esc(JSON.stringify(facts(s?.facts), null, 2))}</pre>${n.comparison ? `<p>Code-state relationship: ${text(relations.has(n.comparison.relationship) ? n.comparison.relationship : 'unknown')}</p>` : ''}</details>`; }).join('')}</section>
<section><h2>Timing and omissions</h2><p>${nodes.some(n => n.kind === 'commit') ? 'Commit records: scoped transcript output is present; this does not verify a Git object or that a commit was caused by this run.' : 'Commit records: unavailable. No independently scoped commit record was supplied.'}</p><p>Each duration states its provenance. Parallel durations are not added into a wall-time total. Unmatched tool ends have unavailable durations.</p><p>Model time and token usage: unavailable. Hook gaps alone do not measure model execution or cost.</p><p>Raw prompts, command output, private paths and unrelated sessions are excluded. Check names and project/session identifiers are represented by aliases.</p></section>
<section><h2>Selected screenshots</h2>${attachments.length ? attachments.map((a, i) => `<figure><img src="${a.data}" alt="Explicitly selected screenshot ${i + 1}"><figcaption>Selected screenshot ${i + 1}. Its pixels were explicitly included; inspect the exact image before sharing.</figcaption></figure>`).join('') : '<p>No screenshots selected.</p>'}</section></main></html>`;
  }
  if (typeof module === 'object' && module.exports) module.exports = { renderEvidenceReport, evidenceImageType };
  else { globalThis.proofEvidenceReport = renderEvidenceReport; globalThis.proofEvidenceImageType = evidenceImageType; }
})();
