import { joinRoom } from "./room.js";

const stepKeys = "12345678qwertyui";
const trackKeys = "zxcv";
const stepCount = stepKeys.length;
const tracks = ["Kick", "Snare", "Closed Hat", "Open Hat"].map((name) => ({ name, muted: false }));
const transportField = tracks.length * stepCount;
const firstMuteField = transportField + 1;
const relay = "wss://nos.lol";

const table = document.querySelector("table");
const play = document.querySelector("#play");
const muteButton = document.querySelector("#mute");
const clear = document.querySelector("#clear");
const tempo = document.querySelector("#tempo");
const status = document.querySelector("#status");
const presence = document.querySelector("#presence");
const eventsSent = document.querySelector("#events-sent");
const eventsReceived = document.querySelector("#events-received");
document.querySelector("#relay-url").textContent = relay;
const header = table.tHead.insertRow();
header.append(document.createElement("td"));

function keyLabel(key) {
  const label = document.createElement("kbd");
  label.textContent = key.toUpperCase();
  label.setAttribute("aria-hidden", "true");
  return label;
}

const columns = Array.from({ length: stepCount }, (_, index) => {
  const th = document.createElement("th");
  th.scope = "col";
  th.textContent = index + 1;
  th.append(keyLabel(stepKeys[index]));
  header.append(th);
  return [th];
});

for (const [trackIndex, track] of tracks.entries()) {
  const row = table.tBodies[0].insertRow();
  row.classList.toggle("active-track", trackIndex === 0);
  const label = document.createElement("th");
  label.scope = "row";
  const heading = document.createElement("div");
  heading.className = "track-heading";
  const name = document.createElement("span");
  name.textContent = track.name;
  name.append(keyLabel(trackKeys[trackIndex]));
  const mute = document.createElement("button");
  mute.type = "button";
  mute.className = "track-mute";
  mute.tabIndex = -1;
  mute.textContent = "M";
  mute.dataset.track = trackIndex;
  mute.setAttribute("aria-label", `Mute ${track.name}`);
  mute.setAttribute("aria-pressed", "false");
  mute.addEventListener("click", () => edit([[firstMuteField + trackIndex, !track.muted]]));
  track.mute = mute;
  heading.append(name, mute);
  label.append(heading);
  row.append(label);
  track.buttons = columns.map((column, index) => {
    const cell = row.insertCell();
    column.push(cell);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "step";
    button.dataset.track = trackIndex;
    button.dataset.column = index;
    button.dataset.field = trackIndex * stepCount + index;
    button.tabIndex = trackIndex === 0 && index === 0 ? 0 : -1;
    button.setAttribute("aria-label", `${track.name}, step ${index + 1}`);
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", (event) => {
      if (event.detail === 0) {
        edit([[Number(button.dataset.field), button.getAttribute("aria-pressed") !== "true"]]);
      }
    });
    cell.append(button);
    return button;
  });
}

let tabStop = tracks[0].buttons[0];

table.addEventListener("focusin", (event) => {
  if (!event.target.matches("[data-track]") || event.target === tabStop) return;
  tabStop.closest("tr").classList.remove("active-track");
  tabStop.tabIndex = -1;
  tabStop = event.target;
  tabStop.tabIndex = 0;
  tabStop.closest("tr").classList.add("active-track");
});

table.addEventListener("keydown", (event) => {
  if (!event.target.matches("[data-track]") || event.altKey || event.metaKey || event.isComposing)
    return;
  let row = Number(event.target.dataset.track);
  let column = Number(event.target.dataset.column ?? -1);
  switch (event.key) {
    case "ArrowLeft":
      column = Math.max(-1, column - 1);
      break;
    case "ArrowRight":
      column = Math.min(stepCount - 1, column + 1);
      break;
    case "ArrowUp":
      row = Math.max(0, row - 1);
      break;
    case "ArrowDown":
      row = Math.min(tracks.length - 1, row + 1);
      break;
    case "Home":
      column = 0;
      if (event.ctrlKey) row = 0;
      break;
    case "End":
      column = stepCount - 1;
      if (event.ctrlKey) row = tracks.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  (tracks[row].buttons[column] ?? tracks[row].mute).focus();
});

document.addEventListener("keydown", (event) => {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.ctrlKey ||
    event.altKey ||
    event.metaKey ||
    event.target.closest("input, textarea, select, [contenteditable]")
  ) {
    return;
  }
  if (event.key === " " && event.shiftKey) {
    event.preventDefault();
    if (!event.repeat) play.click();
    return;
  }
  if (event.shiftKey || event.key.length !== 1) return;

  const key = event.key.toLowerCase();
  const step = stepKeys.indexOf(key);
  const track = trackKeys.indexOf(key);
  if (step === -1 && track === -1 && key !== "m") return;
  event.preventDefault();
  if (event.repeat) return;

  const selected = tracks[Number(tabStop.dataset.track)];
  if (key === "m") selected.mute.click();
  else if (track !== -1) {
    (tracks[track].buttons[Number(tabStop.dataset.column)] ?? tracks[track].mute).focus();
  } else {
    const button = selected.buttons[step];
    button.focus();
    button.click();
  }
});

const roomLeadTime = 500;
const lookahead = 100;
let transport = { anchor: 0, bpm: tempo.valueAsNumber, change: null, stop: 0 };
let session;

function apply(field, value) {
  if (field === transportField) setTransport(value);
  else if (field >= firstMuteField) {
    const track = tracks[field - firstMuteField];
    track.muted = value;
    track.mute.setAttribute("aria-pressed", value);
    track.output?.gain.setTargetAtTime(value ? 0 : 1, audio.currentTime, 0.005);
  } else {
    const track = tracks[Math.floor(field / stepCount)];
    track.buttons[field % stepCount].setAttribute("aria-pressed", value);
  }
}

function edit(changes) {
  if (session) session.edit(changes);
  else for (const [field, value] of changes) apply(field, value);
}

let stroke;

function paint(field) {
  if (stroke.fields.has(field)) return;
  stroke.fields.add(field);
  apply(field, stroke.value);
}

table.addEventListener("pointerdown", (event) => {
  const button = event.target.closest(".step");
  if (!button || event.button !== 0 || stroke) return;
  const field = Number(button.dataset.field);
  stroke = {
    pointer: event.pointerId,
    value: button.getAttribute("aria-pressed") !== "true",
    fields: new Set(),
    last: field,
  };
  table.setPointerCapture(event.pointerId);
  paint(field);
});

function paintTo(event) {
  if (stroke?.pointer !== event.pointerId) return;
  const button = document.elementFromPoint(event.clientX, event.clientY)?.closest(".step");
  if (!button || !table.contains(button)) return;
  const field = Number(button.dataset.field);
  const column = stroke.last % stepCount;
  const row = Math.floor(stroke.last / stepCount);
  const dx = (field % stepCount) - column;
  const dy = Math.floor(field / stepCount) - row;
  const distance = Math.max(Math.abs(dx), Math.abs(dy));
  for (let index = 1; index <= distance; index++) {
    const x = column + Math.round((dx * index) / distance);
    const y = row + Math.round((dy * index) / distance);
    paint(y * stepCount + x);
  }
  stroke.last = field;
}

function finishStroke(event) {
  if (stroke?.pointer !== event.pointerId) return;
  if (event.type === "pointerup") paintTo(event);
  const { fields, value } = stroke;
  stroke = undefined;
  edit(Array.from(fields, (field) => [field, value]));
}

table.addEventListener("pointermove", paintTo);
table.addEventListener("pointerup", finishStroke);
table.addEventListener("pointercancel", finishStroke);
table.addEventListener("lostpointercapture", finishStroke);

clear.addEventListener("click", () => {
  edit(Array.from({ length: transportField }, (_, field) => [field, false]));
});

tempo.addEventListener("change", () => {
  const value = tempo.valueAsNumber;
  const target = transport.change?.bpm ?? transport.bpm;
  const bpm = Number.isFinite(value) ? Math.min(240, Math.max(40, Math.round(value))) : target;
  tempo.value = bpm;
  if (bpm === target) return;

  if (!isPlaying()) {
    edit([[transportField, { anchor: 0, bpm, change: null, stop: 0 }]]);
    return;
  }

  const now = Date.now();
  const active = segmentAt(transport, now);
  const pending = transport.change?.anchor > now ? transport.change : null;
  const anchor = pending?.anchor ?? nextBar(active, now + roomLeadTime);
  const timeline =
    anchor === active.anchor
      ? { anchor, bpm, change: null, stop: 0 }
      : { ...active, change: { anchor, bpm }, stop: 0 };
  edit([[transportField, timeline]]);
});

let audio;
let noise;
let output;
let timer;
let cursor;
let audioEnabled = false;
let switchingAudio = false;
let currentStep;

function isPlaying() {
  return Boolean(transport.anchor && !transport.stop);
}

function segmentAt(timeline, time) {
  return timeline.change && time >= timeline.change.anchor - 0.5
    ? timeline.change
    : {
        anchor: timeline.anchor,
        bpm: timeline.bpm,
      };
}

function nextBar(segment, time) {
  const length = (15_000 * stepCount) / segment.bpm;
  const bars = Math.max(0, Math.ceil((time - segment.anchor) / length));
  return Math.round(segment.anchor + bars * length);
}

function kick(time, destination) {
  const oscillator = audio.createOscillator();
  oscillator.frequency.setValueAtTime(150, time);
  oscillator.frequency.exponentialRampToValueAtTime(42, time + 0.15);
  playVoice(oscillator, oscillator, time, 0.24, 0.85, destination);
}

function percussion(time, frequency, type, duration, volume, destination) {
  const source = audio.createBufferSource();
  source.buffer = noise;
  const filter = audio.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  source.connect(filter);
  source.onended = () => filter.disconnect();
  playVoice(source, filter, time, duration, volume, destination);
}

function playVoice(source, input, time, duration, volume, destination) {
  const gain = audio.createGain();
  gain.gain.setValueAtTime(volume, time);
  gain.gain.exponentialRampToValueAtTime(0.001, time + duration);
  input.connect(gain).connect(destination);
  source.addEventListener("ended", () => gain.disconnect(), { once: true });
  source.start(time);
  source.stop(time + duration);
}

const voices = [
  kick,
  (time, destination) => percussion(time, 1800, "bandpass", 0.16, 0.65, destination),
  (time, destination) => percussion(time, 7000, "highpass", 0.045, 0.26, destination),
  (time, destination) => percussion(time, 6200, "highpass", 0.22, 0.22, destination),
];

function schedule() {
  const now = Date.now();
  if (transport.stop && now >= transport.stop) {
    stopPlayback();
    return;
  }
  const audioTime = audio.currentTime;
  cursor = Math.max(cursor, now);

  // Both tempo segments are anchored to a shared downbeat.
  while (cursor < now + lookahead) {
    const segment = segmentAt(transport, cursor);
    const interval = 15_000 / segment.bpm;
    const beat = Math.max(0, Math.ceil((cursor - segment.anchor) / interval));
    const time = segment.anchor + beat * interval;
    const changeAt = transport.change?.anchor;
    if (changeAt && segment.anchor < changeAt && time >= changeAt - 0.5) {
      cursor = Math.max(cursor, changeAt);
      continue;
    }
    if (time >= now + lookahead || (transport.stop && time >= transport.stop)) break;

    const step = beat % stepCount;
    const noteTime = audioTime + (time - now) / 1000;
    tracks.forEach((track, index) => {
      if (track.buttons[step].getAttribute("aria-pressed") === "true")
        voices[index](noteTime, track.output);
    });
    cursor = time + 1;
  }
}

function highlight(step) {
  if (step === currentStep) return;
  columns[currentStep]?.forEach((cell) => cell.classList.remove("current"));
  currentStep = step;
  columns[currentStep]?.forEach((cell) => cell.classList.add("current"));
}

function draw() {
  if (transport.anchor) {
    const now = Date.now();
    const time = transport.stop ? Math.min(now, transport.stop - 1) : now;
    const segment = segmentAt(transport, time);
    const beat = Math.max(0, Math.floor(((time - segment.anchor) * segment.bpm) / 15_000));
    highlight(beat % stepCount);
  } else {
    highlight(0);
  }
  requestAnimationFrame(draw);
}

function stopPlayback() {
  clearInterval(timer);
  timer = undefined;
  for (const track of tracks) {
    track.output?.disconnect();
    track.output = undefined;
  }
  output?.disconnect();
  output = undefined;
}

function startPlayback(joinAtBar = true) {
  stopPlayback();
  const now = Date.now();
  if (
    !audioEnabled ||
    audio?.state !== "running" ||
    !transport.anchor ||
    (transport.stop && transport.stop <= now)
  ) {
    return;
  }
  const segment = segmentAt(transport, now);
  cursor = joinAtBar ? nextBar(segment, now) : now;
  if (joinAtBar && transport.change?.anchor > now) {
    cursor = Math.min(cursor, transport.change.anchor);
  }
  output = audio.createGain();
  output.gain.value = 0.65;
  output.connect(audio.destination);
  for (const track of tracks) {
    track.output = audio.createGain();
    track.output.gain.value = track.muted ? 0 : 1;
    track.output.connect(output);
  }
  scheduleMute();
  schedule();
  timer = setInterval(schedule, 25);
}

function scheduleMute() {
  if (!output || !transport.stop) return;
  output.gain.setValueAtTime(
    0,
    audio.currentTime + Math.max(0, transport.stop - Date.now()) / 1000,
  );
}

function setTransport(value) {
  const now = Date.now();
  const previous = transport;
  const before = segmentAt(previous, now);
  const after = segmentAt(value, now);
  transport = value;
  tempo.value = value.change?.bpm ?? value.bpm;
  if (!value.anchor || (value.stop && value.stop <= now)) stopPlayback();
  else if (timer === undefined || before.anchor !== after.anchor || before.bpm !== after.bpm) {
    startPlayback();
  } else if (
    value.change?.anchor < cursor &&
    (value.change.anchor !== previous.change?.anchor || value.change.bpm !== previous.change?.bpm)
  ) {
    startPlayback(false);
  } else if (value.stop !== previous.stop) {
    output.gain.cancelScheduledValues(audio.currentTime);
    scheduleMute();
  }
  play.textContent = isPlaying() ? "Stop" : "Play";
}

async function setAudio(enabled) {
  if (switchingAudio || enabled === audioEnabled) return;
  switchingAudio = true;
  status.hidden = true;
  try {
    if (!enabled) {
      audioEnabled = false;
      stopPlayback();
      await audio.suspend();
    } else {
      if (!audio) {
        audio = new AudioContext();
        noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * 0.25), audio.sampleRate);
        const samples = noise.getChannelData(0);
        for (let index = 0; index < samples.length; index++) samples[index] = Math.random() * 2 - 1;
      }
      await audio.resume();
      audioEnabled = true;
      startPlayback();
    }
  } catch (error) {
    status.textContent = "Could not switch audio output.";
    status.hidden = false;
    console.error(error);
  } finally {
    muteButton.textContent = audioEnabled ? "Mute" : "Unmute";
    switchingAudio = false;
  }
}

muteButton.addEventListener("click", () => {
  void setAudio(!audioEnabled);
});

play.addEventListener("click", () => {
  if (isPlaying()) {
    const stop = Date.now() + (session ? roomLeadTime : 0);
    edit([[transportField, { ...transport, stop }]]);
  } else {
    void setAudio(true);
    const anchor = Date.now() + (session ? roomLeadTime : 25);
    const bpm = transport.change?.bpm ?? transport.bpm;
    edit([[transportField, { anchor, bpm, change: null, stop: 0 }]]);
  }
});

function validTransport(value) {
  const validTime = (time) =>
    Number.isSafeInteger(time) && time >= 0 && time <= Date.now() + 300_000;
  const validBpm = (bpm) => Number.isInteger(bpm) && bpm >= 40 && bpm <= 240;
  return (
    value !== null &&
    typeof value === "object" &&
    validTime(value.anchor) &&
    validTime(value.stop) &&
    validBpm(value.bpm) &&
    (value.change === null ||
      (validTime(value.change?.anchor) &&
        value.anchor > 0 &&
        value.change.anchor > value.anchor &&
        validBpm(value.change.bpm)))
  );
}

draw();

try {
  session = joinRoom({
    relay,
    room: "main",
    fieldCount: firstMuteField + tracks.length,
    validValue: (field, value) =>
      field === transportField ? validTransport(value) : typeof value === "boolean",
    apply,
    reportPresence(count) {
      presence.textContent = `Online: ${count ?? "—"}`;
    },
    reportTraffic(sent, received) {
      eventsSent.textContent = sent;
      eventsReceived.textContent = received;
    },
    report(message, ended) {
      if (ended) session = undefined;
      reportConnection(message);
    },
  });
} catch {
  reportConnection("Could not open the relay connection.");
}

function reportConnection(message) {
  if (message === "Connected" || message === "Connecting…") return;
  console.warn(message);
}
