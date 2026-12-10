import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools/pure";

const kind = 25078;
const subscription = "beatr";
const heartbeatInterval = 10_000;
const presenceTimeout = 45_000;
const hexKey = /^[0-9a-f]{64}$/;

export function joinRoom({
  relay,
  room,
  fieldCount,
  validValue,
  apply,
  report,
  reportPresence,
  reportTraffic,
}) {
  const secret = generateSecretKey();
  const author = getPublicKey(secret);
  const topic = `beatr-v1:${room}`;
  const state = new Map();
  const peers = new Map();
  let heartbeat;
  let visibleCount;
  let clock = 0;
  let sequence = 0;
  let sent = 0;
  let received = 0;
  let socket;
  let ready = false;
  let closed = false;
  let retry;
  let timeout;
  let delay = 1000;

  function publish(payload) {
    if (!ready || socket.readyState !== WebSocket.OPEN) return;
    const event = finalizeEvent(
      {
        kind,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["t", topic]],
        content: JSON.stringify({ ...payload, sequence: ++sequence }),
      },
      secret,
    );
    socket.send(JSON.stringify(["EVENT", event]));
    reportTraffic(++sent, received);
  }

  function updatePresence() {
    for (const [peer, lastSeen] of peers) {
      if (Date.now() - lastSeen >= presenceTimeout) peers.delete(peer);
    }
    const count = ready ? peers.size + 1 : null;
    if (count === visibleCount) return;
    visibleCount = count;
    reportPresence(count);
  }

  function sendPresence() {
    publish({ presence: true });
    updatePresence();
  }

  function resetPresence() {
    clearInterval(heartbeat);
    peers.clear();
    updatePresence();
  }

  function shareState() {
    if (state.size) publish({ changes: [...state.values()] });
  }

  function merge(changes) {
    if (!Array.isArray(changes) || changes.length > fieldCount) return;
    for (const change of changes) {
      if (!Array.isArray(change) || change.length !== 4) continue;
      const [field, value, revision, writer] = change;
      if (
        !Number.isInteger(field) ||
        field < 0 ||
        field >= fieldCount ||
        !validValue(field, value) ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        revision > Date.now() + 300_000 ||
        typeof writer !== "string" ||
        !hexKey.test(writer)
      ) {
        continue;
      }
      const previous = state.get(field);
      if (previous) {
        const [, previousValue, previousRevision, previousWriter] = previous;
        if (
          revision < previousRevision ||
          (revision === previousRevision &&
            (writer < previousWriter ||
              (writer === previousWriter &&
                JSON.stringify(value) <= JSON.stringify(previousValue))))
        ) {
          continue;
        }
      }
      state.set(field, change);
      clock = Math.max(clock, revision);
      apply(field, value);
    }
  }

  function receive(event) {
    if (
      event?.kind !== kind ||
      event.pubkey === author ||
      typeof event.content !== "string" ||
      event.content.length > 12_000 ||
      !verifyEvent(event) ||
      !event.tags.some(([key, value]) => key === "t" && value === topic)
    ) {
      return;
    }
    const payload = JSON.parse(event.content);
    reportTraffic(sent, ++received);
    if (payload?.hello === true || payload?.presence === true) {
      peers.set(event.pubkey, Date.now());
      updatePresence();
      if (payload.hello === true) {
        sendPresence();
        shareState();
      }
    } else {
      merge(payload?.changes);
    }
  }

  function connect() {
    report("Connecting…");
    socket = new WebSocket(relay);
    timeout = setTimeout(() => socket.close(), 10_000);
    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify(["REQ", subscription, { kinds: [kind], "#t": [topic], limit: 0 }]),
      );
    });
    socket.addEventListener("message", ({ data }) => {
      if (closed || typeof data !== "string" || data.length > 16_000) return;
      try {
        const [type, id, value, reason] = JSON.parse(data);
        if (type === "EOSE" && id === subscription && !ready) {
          clearTimeout(timeout);
          ready = true;
          delay = 1000;
          report("Connected");
          publish({ hello: true });
          updatePresence();
          heartbeat = setInterval(sendPresence, heartbeatInterval);
          shareState();
        } else if (type === "EVENT" && id === subscription) {
          receive(value);
        } else if (type === "OK" && value === false && typeof reason === "string") {
          if (!reason.startsWith("mute:")) report(`Relay rejected an event: ${reason}`);
        } else if (type === "CLOSED" && id === subscription) {
          leave();
          report(`Relay closed the subscription: ${value}`, true);
        }
      } catch {
        // Ignore malformed relay messages.
      }
    });
    socket.addEventListener("close", () => {
      clearTimeout(timeout);
      ready = false;
      resetPresence();
      if (closed) return;
      report("Disconnected. Reconnecting…");
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 15_000);
    });
  }

  function leave() {
    closed = true;
    ready = false;
    resetPresence();
    clearTimeout(timeout);
    clearTimeout(retry);
    socket.close();
  }

  connect();
  return {
    edit(edits) {
      clock = Math.max(Date.now(), clock + 1);
      const changes = edits.map(([field, value]) => [field, value, clock, author]);
      merge(changes);
      publish({ changes });
    },
    leave,
  };
}
