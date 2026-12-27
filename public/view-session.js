import { authorize, send } from './private-console.js';

// Foreground, view-only still frames. No audio capture or remote input.
export function viewing(root, { btn, icon }) {
  let current,
    closed = false;
  const capture = !!navigator.mediaDevices?.getDisplayMedia;

  function idle(message = 'No device connected') {
    root.innerHTML =
      '<div class="summary">' +
      icon('off') +
      '<span role="status"></span></div><section class="card"><h3>View a shared screen</h3><p>Enter the code shown on the sharing device. Verify your passkey on each. Sessions end after 90 seconds.</p><label>Pairing code<input autocomplete="off" autocapitalize="off" maxlength="12" placeholder="12 characters"></label><button class="wide bright" id="viewer">Connect as viewer</button></section><section class="card"><h3>Share from this device</h3><p>Choose a window after verification. The private server relays still images and holds the latest in memory. No audio. Hiding this page ends sharing.</p><button id="host" class="wide">Start screen share</button></section><p>Remote input and live voice unavailable.</p>' +
      btn('limits', 'Check device capabilities ' + icon('more'), 'wide');
    root.querySelector('[role=status]').textContent = message;

    const host = root.querySelector('#host');
    host.disabled = !capture;
    if (!capture) host.textContent = 'Screen capture unavailable here';
  }
  const alive = (s) => current === s && !closed && root.isConnected && !document.hidden;
  const signal = (s, op, frame) => send({ action: 'signal', key: s.key, op, frame });
  function end(s, message = 'Session ended') {
    if (current !== s) return;
    current = null;
    clearInterval(s.timer);
    clearTimeout(s.stale);
    clearTimeout(s.limit);
    s.stream?.getTracks().forEach((t) => t.stop());

    if (s.key) signal(s, 'stop').catch(() => {});
    if (!closed) idle(message);
  }
  async function share(s) {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (!alive(s)) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      s.stream = stream;
      const track = stream.getVideoTracks()[0];
      track.onended = () => end(s);
      s.video.srcObject = stream;
      await s.video.play();
      if (!alive(s)) return;
      await signal(s, 'ready');
      if (alive(s)) s.label.textContent = 'Waiting for viewer · Code ' + s.code;
    } catch {
      end(s, 'Sharing cancelled or unavailable.');
    }
  }
  function frame(s) {
    const canvas = s.canvas,
      video = s.video;
    const scale = Math.min(1, 800 / video.videoWidth, 600 / video.videoHeight);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.65, 0.4, 0.2]) {
      const value = canvas.toDataURL('image/jpeg', quality);
      if (value.length <= 96000) return value;
    }
    throw Error();
  }
  async function update(s) {
    if (!alive(s) || s.until <= Date.now()) return end(s, 'Session expired');
    root.querySelector('.meta').textContent =
      'Screen previews · ' + Math.ceil((s.until - Date.now()) / 1000) + 's remaining';
    if (s.polling) return;
    s.polling = true;
    try {
      const op = s.host && s.paired ? (s.paused ? 'pause' : 'frame') : 'poll';
      const reply = await signal(s, op, op === 'frame' ? frame(s) : undefined);
      if (!alive(s)) return;
      if (s.host) {
        if (reply.paired) {
          s.paired = true;
          root.querySelector('#pause').hidden = false;
          s.label.textContent = s.paused ? 'Paused · Preview hidden' : 'Sharing · View only';
        }
      } else {
        const img = root.querySelector('img');
        clearTimeout(s.stale);
        if (reply.frame && Math.abs(Date.now() - reply.updated) < 2500) {
          img.src = reply.frame;
          img.hidden = false;
          s.label.textContent = 'Receiving · View only';
          s.stale = setTimeout(
            () => {
              img.removeAttribute('src');
              img.hidden = true;
              s.label.textContent = 'Preview stale';
            },
            Math.max(0, 2500 - Math.abs(Date.now() - reply.updated)),
          );
        } else {
          img.removeAttribute('src');
          img.hidden = true;
          s.label.textContent = reply.paused ? 'Sharing paused' : 'Waiting for a fresh preview…';
        }
      }
    } catch {
      end(s, 'Session closed or connection lost.');
    } finally {
      s.polling = false;
    }
  }
  async function start(host) {
    if (current) return;
    const code = root.querySelector('input').value.trim().toLowerCase();
    if (!host && !/^[a-f0-9]{12}$/.test(code)) {
      root.querySelector('[role=status]').textContent =
        'Enter the 12-character code from the sharing device.';
      return;
    }
    const s = (current = { host });
    root.innerHTML =
      '<section class="card"><h3 role="status">Verifying passkey…</h3><video muted autoplay playsinline></video><p class="meta"></p><button id="pause" class="wide" hidden>Pause</button><button id="stop" class="wide">Emergency stop</button></section>';
    s.video = root.querySelector('video');
    s.label = root.querySelector('h3');
    try {
      const session = await authorize(host ? { kind: 'share' } : { kind: 'view', code }, () => alive(s));
      Object.assign(s, session);
      if (!alive(s)) {
        signal(s, 'stop').catch(() => {});
        return;
      }
      if (s.until <= Date.now()) throw Error();
      s.limit = setTimeout(() => end(s, 'Session expired'), Math.min(90000, s.until - Date.now()));
      s.timer = setInterval(() => update(s), 500);
      if (host) {
        s.canvas = document.createElement('canvas');
        s.label.textContent =
          'Choose one window. The private server receives its images while a viewer is paired.';
        const choose = document.createElement('button');
        choose.className = 'wide bright';
        choose.textContent = 'Choose screen';
        choose.onclick = () => {
          choose.remove();
          share(s);
        };
        s.video.before(choose);
      } else {
        const img = document.createElement('img');
        img.alt = 'Shared window';
        img.hidden = true;
        s.video.replaceWith(img);
        s.label.textContent = 'Connecting to shared screen…';
      }
    } catch (e) {
      end(
        s,
        e.message === 'service'
          ? 'Pairing service unavailable. No session started.'
          : 'Pairing failed. Check the code, passkey and network.',
      );
    }
  }
  root.onclick = (e) => {
    const id = e.target.id;
    if (id === 'host' || id === 'viewer') start(id === 'host');
    if (id === 'stop' && current) end(current);
    if (id === 'pause' && current?.host && current.stream) {
      const track = current.stream.getVideoTracks()[0];
      track.enabled = !track.enabled;
      current.paused = !track.enabled;
      current.label.textContent = track.enabled ? 'Sharing · View only' : 'Paused · Preview hidden';
      e.target.textContent = track.enabled ? 'Pause' : 'Resume';
    }
  };
  idle();
  return () => {
    closed = true;
    if (current) end(current);
    root.replaceChildren();
  };
}
