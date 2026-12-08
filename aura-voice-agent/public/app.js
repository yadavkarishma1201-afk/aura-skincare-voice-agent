// Aura voice agent client: browser STT (Web Speech API) -> /api/chat (LLM + tools) -> browser TTS.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const $ = (id) => document.getElementById(id);

const GREETING = "Namaste! Thank you for calling Aura Skincare. I'm Aria. How can I help you today?";
const STATES = {
  idle: ['Idle', 'Press Start Call to begin'],
  listening: ['Listening', 'Go ahead, I’m listening'],
  thinking: ['Thinking', 'One moment…'],
  speaking: ['Speaking', 'Aria is replying'],
};

let state = 'idle', callActive = false, busy = false, recActive = false;
let rec = null, voice = null, sessionId = null;
let history = [];      // [{role, content}] sent to the LLM
let transcript = [];   // [{role, text, ts}] shown after call
let toolLog = [];      // tool calls made during the call

function setState(s) {
  state = s;
  $('orb').className = 'orb ' + s;
  $('stateLabel').textContent = STATES[s][0];
  $('stateHint').textContent = STATES[s][1];
}

function addMsg(container, role, text) {
  const d = document.createElement('div');
  d.className = 'msg ' + role;
  if (role === 'tool') d.textContent = '⚙ ' + text;
  else d.innerHTML = `<b>${role === 'user' ? 'You' : 'Aria'}</b> `;
  if (role !== 'tool') d.append(document.createTextNode(text));
  container.appendChild(d);
  container.scrollTop = container.scrollHeight;
}

function log(role, text) {
  if (role !== 'tool') transcript.push({ role, text, ts: new Date().toISOString() });
  addMsg($('live'), role, text);
}

// ---------- TTS ----------
function pickVoice() {
  const vs = speechSynthesis.getVoices();
  const lang = $('lang').value;
  const byLang = vs.filter((v) => v.lang.replace('_', '-') === lang);
  voice =
    byLang.find((v) => /heera|neerja|veena|raveena|kalpana|female/i.test(v.name)) ||
    byLang[0] ||
    vs.find((v) => v.lang.startsWith('en-IN')) ||
    vs.find((v) => v.lang.startsWith('hi')) ||
    vs.find((v) => v.lang.startsWith('en-GB')) ||
    null;
}
speechSynthesis.onvoiceschanged = pickVoice;
$('lang').addEventListener('change', pickVoice);

const clean = (t) => t.replace(/[*_#`>~]/g, '').replace(/\s+/g, ' ').trim();

function speak(text) {
  return new Promise((resolve) => {
    setState('speaking');
    // Without headphones, mic would hear Aria: stop listening while she talks.
    if (!$('interrupt').checked) stopRec();
    else startRec();
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(clean(text));
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = $('lang').value;
    u.rate = 1.05;
    u.onend = u.onerror = () => resolve();
    speechSynthesis.speak(u);
  });
}

// ---------- STT ----------
function startRec() {
  if (!SR || !callActive || recActive) return;
  rec = new SR();
  rec.lang = $('lang').value;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  rec.onstart = () => { recActive = true; };
  rec.onend = () => {
    recActive = false;
    $('interim').textContent = '';
    // keep the mic open for the whole call, except while thinking/speaking (unless interrupt is on)
    if (callActive && !busy && (state === 'listening' || (state === 'speaking' && $('interrupt').checked))) {
      setTimeout(startRec, 150);
    }
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      alert('Microphone blocked. Allow mic access in your browser, or use the text box.');
      endCall();
    }
    // 'no-speech' / 'aborted' / 'network': onend restarts if appropriate
  };
  rec.onresult = (ev) => {
    let interim = '', final = '', conf = 1;
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) { final += r[0].transcript; conf = r[0].confidence || 1; }
      else interim += r[0].transcript;
    }
    // barge-in: customer talks while Aria is speaking
    if (state === 'speaking' && (interim || final)) {
      speechSynthesis.cancel();
      setState('listening');
    }
    $('interim').textContent = interim ? '… ' + interim : '';
    if (final.trim() && !busy) handleUtterance(final.trim(), conf);
  };
  try { rec.start(); } catch (_) {}
}
function stopRec() {
  if (rec) { try { rec.abort(); } catch (_) {} }
  recActive = false;
}

// ---------- Turn handling ----------
async function handleUtterance(text, confidence = 1) {
  if (!callActive || busy) return;
  busy = true;
  stopRec();
  setState('thinking');
  log('user', text);
  const unclear = confidence < 0.5 || text.length < 2;
  history.push({ role: 'user', content: unclear ? `[unclear audio, low confidence] ${text}` : text });
  let reply;
  try {
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, messages: history }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.status);
    reply = j.reply;
    (j.toolCalls || []).forEach((t) => {
      toolLog.push({ name: t.name, input: t.input, output: t.output });
      addMsg($('live'), 'tool', `${t.name}(${JSON.stringify(t.input)}) → ${t.output.found === false || t.output.success === false ? (t.output.error || 'failed') : 'ok'}`);
    });
    history.push({ role: 'assistant', content: reply });
  } catch (e) {
    console.error(e);
    history.pop();
    reply = "Sorry, I'm having a little trouble connecting. Could you please say that again?";
  }
  if (!callActive) { busy = false; return; }
  log('agent', reply);
  await speak(reply);
  busy = false;
  if (callActive) { setState('listening'); startRec(); }
}

// ---------- Call lifecycle ----------
async function startCall() {
  if (!SR) $('stateHint').textContent = 'Speech recognition not supported here. Use Chrome/Edge, or type below.';
  pickVoice();
  sessionId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  history = []; transcript = []; toolLog = [];
  $('live').innerHTML = ''; $('summaryCard').hidden = true;
  callActive = true; busy = true;
  $('startBtn').disabled = true; $('endBtn').disabled = false;
  $('typeInput').disabled = false; $('typeBtn').disabled = false;
  log('agent', GREETING);
  history.push({ role: 'user', content: '[call connected]' }, { role: 'assistant', content: GREETING });
  await speak(GREETING);
  busy = false;
  if (callActive) { setState('listening'); startRec(); }
}

async function endCall() {
  if (!callActive) return;
  callActive = false; busy = false;
  speechSynthesis.cancel(); stopRec();
  setState('idle');
  $('startBtn').disabled = false; $('endBtn').disabled = true;
  $('typeInput').disabled = true; $('typeBtn').disabled = true;

  $('summaryCard').hidden = false;
  $('finalTranscript').innerHTML = '';
  transcript.forEach((t) => addMsg($('finalTranscript'), t.role, t.text));
  $('toolJson').textContent = toolLog.length ? JSON.stringify(toolLog, null, 2) : '(no tools called)';
  $('summaryJson').textContent = 'Generating summary…';
  $('summaryCard').scrollIntoView({ behavior: 'smooth' });
  try {
    const r = await fetch('/api/summary', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ transcript, toolLog: toolLog.map((t) => ({ name: t.name, input: t.input, found: t.output.found, success: t.output.success })) }),
    });
    $('summaryJson').textContent = JSON.stringify(await r.json(), null, 2);
  } catch (e) {
    $('summaryJson').textContent = 'Could not generate summary: ' + e.message;
  }
}

$('startBtn').onclick = startCall;
$('endBtn').onclick = endCall;
$('typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('typeInput').value.trim();
  if (!v || busy) return;
  $('typeInput').value = '';
  speechSynthesis.cancel();
  handleUtterance(v, 1);
});

// ---------- Test orders helper ----------
fetch('/api/orders').then((r) => r.json()).then((orders) => {
  $('orders').innerHTML = orders.map((o) => `
    <div class="order" data-id="${o.order_id}">
      <span class="tag">${o.status}</span>
      <div class="id">${o.order_id}</div>
      <div>${o.customer} · ${o.product} · ₹${o.value}</div>
      <div class="muted">${o.carrier ? o.carrier + ' ' + o.tracking_id + ' · ' : ''}${o.notes}</div>
    </div>`).join('');
  $('orders').querySelectorAll('.order').forEach((el) => {
    el.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(el.dataset.id); $('typeInput').value = el.dataset.id; };
  });
}).catch(() => { $('orders').textContent = 'Could not load orders.'; });
