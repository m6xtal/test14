const roomCode = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "").toUpperCase();
const el = (id) => document.getElementById(id);

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", headers: { "Content-Type": "application/json", ...(options.headers || {}) }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Не удалось загрузить комнату.");
  return data;
}

function videoInfo(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("В комнате указана некорректная ссылка на видео."); }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "youtu.be" || host.endsWith("youtube.com")) {
    const id = host === "youtu.be" ? parsed.pathname.split("/").filter(Boolean)[0] : (parsed.searchParams.get("v") || parsed.pathname.match(/\/(?:embed|shorts|live)\/([^/?]+)/)?.[1]);
    if (!id) throw new Error("Не удалось определить видео YouTube по ссылке.");
    return { platform: "youtube", id };
  }
  if (host === "rutube.ru") {
    const match = parsed.pathname.match(/(?:video|play\/embed)\/([a-zA-Z0-9]+)/);
    if (!match) throw new Error("Не удалось определить видео Rutube по ссылке.");
    return { platform: "rutube", id: match[1] };
  }
  if (host === "vk.com" || host.endsWith("vkvideo.ru")) {
    const pathMatch = parsed.pathname.match(/video(-?\d+_\d+)/);
    const queryMatch = parsed.search.match(/(?:^|[?&])oid=(-?\d+).*?(?:^|&)id=(\d+)/);
    if (!pathMatch && !queryMatch) throw new Error("Не удалось определить видео VK по ссылке.");
    return { platform: "vk", id: pathMatch ? pathMatch[1] : `${queryMatch[1]}_${queryMatch[2]}` };
  }
  throw new Error("Поддерживаются только Rutube, YouTube и VK Видео.");
}

let lastPlaybackVersion = null;
let playbackPoll = null;
let playbackRequestBusy = false;
let playerReady = false;
let isRoomOwner = false;
let currentUserId = null;

async function sendPlayback(action, position) {
  if (!isRoomOwner) return;
  try {
    const state = await api(`/api/rooms/${encodeURIComponent(roomCode)}/playback`, {
      method: "POST",
      body: JSON.stringify({ action, position: Math.max(0, Number(position) || 0) }),
    });
    // Do not re-apply the owner's own action on the next polling tick.
    lastPlaybackVersion = stateVersion(state);
  } catch (error) {
    el("room-status").textContent = error.message || "Нет связи с синхронизацией";
  }
}

function stateVersion(state) {
  return state.updated_at || `${state.playing}:${state.position}`;
}

async function applyLatestPlayback(force = false) {
  if (playbackRequestBusy || !playerReady) return;
  playbackRequestBusy = true;
  try {
    const state = await api(`/api/rooms/${encodeURIComponent(roomCode)}/playback`);
    const version = stateVersion(state);
    if (!force && version === lastPlaybackVersion) return;
    lastPlaybackVersion = version;
    // The owner already has the live local playback. Other tabs/devices follow the server.
    if (isRoomOwner && state.updated_by === currentUserId && !force) return;

    const updatedAt = new Date(state.updated_at).getTime();
    const age = Number.isFinite(updatedAt) ? Math.max(0, (Date.now() - updatedAt) / 1000) : 0;
    const position = Number(state.position || 0) + (state.playing ? age : 0);
    window.TogetherPlayer.apply({ playing: Boolean(state.playing), position });
    el("room-status").textContent = state.playing
      ? "Синхронизация активна · воспроизведение"
      : "Синхронизация активна · пауза";
  } catch {
    el("room-status").textContent = "Ожидаем связь с сервером...";
  } finally {
    playbackRequestBusy = false;
  }
}

async function init() {
  try {
    const [room, me] = await Promise.all([
      api(`/api/rooms/${encodeURIComponent(roomCode)}`),
      api("/api/auth/me"),
    ]);
    currentUserId = me.id;
    isRoomOwner = room.owner_id === me.id;
    el("room-title").textContent = room.name;
    el("room-code").textContent = room.code;
    el("room-video-label").textContent = room.video_url;
    const video = videoInfo(room.video_url);

    window.TogetherPlayer.load(video, {
      interactive: isRoomOwner,
      onReady: async () => {
        playerReady = true;
        el("room-status").textContent = "Подключаем синхронизацию...";
        await applyLatestPlayback(true);
        if (playbackPoll) clearInterval(playbackPoll);
        playbackPoll = setInterval(() => applyLatestPlayback(false), 900);
      },
      onAction: ({ action, position }) => sendPlayback(action, position),
    });

    el("copy-room-code").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(room.code);
        el("copy-room-code").textContent = "Скопировано ✓";
        setTimeout(() => { el("copy-room-code").textContent = "Копировать код"; }, 1800);
      } catch { el("room-message").textContent = `Код комнаты: ${room.code}`; }
    });

    if (!isRoomOwner) {
      el("room-status").textContent = "Подключаемся к просмотру владельца...";
      el("room-message").textContent = "Вы смотрите вместе с создателем комнаты. Воспроизведение, пауза и перемотка доступны только владельцу.";
    } else if (video.platform === "vk") {
      el("room-message").textContent = "Вы создатель комнаты. Управление VK Видео зависит от возможностей встроенного плеера; синхронизация действий VK может быть ограничена.";
    } else {
      el("room-message").textContent = "Вы создатель комнаты: управляйте видео, остальные участники будут следовать за вами.";
    }
  } catch (error) {
    el("room-title").textContent = "Не удалось открыть комнату";
    el("room-error").textContent = error.message;
    el("room-status").textContent = "Нет подключения";
  }
}

el("leave-room").addEventListener("click", () => { location.href = "/"; });
init();
