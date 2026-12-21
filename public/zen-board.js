import { fetchStatus } from './status.js';
import { sendOrder } from './send.js';

const unlock = document.querySelector('#unlock');
const list = document.querySelector('#conversation');
const composer = document.querySelector('#composer');
const message = document.querySelector('#message');
const status = document.querySelector('#status');
const send = composer.querySelector('button');

let watch = '';
let refreshing = false;

async function refresh() {
  if (!watch || refreshing || document.hidden) return;
  refreshing = true;
  try {
    const response = await fetch('/api/status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'board', watch }),
    });
    const data = await response.json();
    if (response.status === 401) {
      watch = '';
      list.replaceChildren();
      list.hidden = composer.hidden = true;
      unlock.hidden = false;
    }
    if (!response.ok) throw new Error(data.error ?? 'Board is unavailable.');
    list.replaceChildren(...(data.messages.length ? data.messages : ['No recent requests.']).map((text) => {
      const li = document.createElement('li');
      li.textContent = text;
      return li;
    }));
  } catch (error) {
    status.textContent = error.message;
  } finally {
    refreshing = false;
  }
}

unlock.addEventListener('click', async () => {
  unlock.disabled = true;
  status.textContent = '';
  try {
    ({ watch } = await fetchStatus(true));
    if (!watch) throw new Error('The board could not be unlocked.');
    unlock.hidden = true;
    list.hidden = composer.hidden = false;
    await refresh();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    unlock.disabled = false;
  }
});

composer.addEventListener('submit', async (event) => {
  event.preventDefault();
  const text = message.value.trim();
  if (!text || !watch || send.disabled) return;
  send.disabled = message.readOnly = true;
  status.textContent = '';
  try {
    const result = await sendOrder({ kind: 'message', text, project: 'zen-trade' });
    message.value = '';
    status.textContent = result.boardUpdated
      ? 'Posted to the board. Waiting for crew check-in.'
      : 'Message saved, but its board entry is pending.';
    await refresh();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    send.disabled = message.readOnly = false;
  }
});

setInterval(() => void refresh(), 15000);
document.addEventListener('visibilitychange', () => void refresh());
