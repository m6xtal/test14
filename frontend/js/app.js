const $ = (id) => document.getElementById(id);
const tabs = document.querySelectorAll(".tab");
const panels = {
  create: $("panel-create"),
  mine: $("panel-mine"),
  join: $("panel-join"),
};

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Не удалось выполнить запрос.");
  return data;
}

function selectTab(name) {
  tabs.forEach((tab) => tab.classList.toggle("active", tab.dataset.tab === name));
  Object.entries(panels).forEach(([key, panel]) => panel.classList.toggle("hidden", key !== name));
  if (name === "mine") loadRooms();
  if (name === "join") loadRecentRooms();
}
tabs.forEach((tab) => tab.addEventListener("click", () => selectTab(tab.dataset.tab)));

async function loadProfile() {
  try {
    const user = await api("/api/auth/me");
    $("profile-username").textContent = user.username;
    $("profile-avatar").textContent = (user.username[0] || "?").toUpperCase();
    $("profile-method").textContent = user.auth_method === "password" ? "Логин и пароль" : user.auth_method;
    $("profile-id").textContent = user.id;
    $("profile-menu-method").textContent = "Метод входа: " + (user.auth_method === "password" ? "логин и пароль" : user.auth_method);
  } catch {
    window.location.href = "/login";
  }
}

$("profile-button").addEventListener("click", () => $("profile-menu").classList.toggle("hidden"));
document.addEventListener("click", (event) => {
  if (!$("profile-button").contains(event.target) && !$("profile-menu").contains(event.target)) {
    $("profile-menu").classList.add("hidden");
  }
});
$("logout-button").addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST" });
  window.location.href = "/login";
});

$("create-room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("create-error").textContent = "";
  try {
    const room = await api("/api/rooms", {
      method: "POST",
      body: JSON.stringify({
        name: $("room-name").value.trim(),
        video_url: $("room-video-url").value.trim(),
      }),
    });
    window.location.href = `/room/${room.code}`;
  } catch (error) {
    $("create-error").textContent = error.message;
  }
});

function closeCreateForm() {
  $("create-room-form").classList.add("form-closed");
  $("create-room-form").reset();
  $("create-error").textContent = "";
}
function openCreateForm() {
  $("create-room-form").classList.remove("form-closed");
}
$("cancel-create-room").addEventListener("click", closeCreateForm);
tabs.forEach((tab) => {
  if (tab.dataset.tab === "create") tab.addEventListener("click", openCreateForm);
});

async function loadRooms() {
  const list = $("room-list");
  list.innerHTML = '<div class="empty-state panel">Загрузка...</div>';
  try {
    const rooms = await api("/api/rooms");
    if (!rooms.length) {
      list.innerHTML = '<div class="empty-state panel">Пока нет комнат. Создай первую комнату.</div>';
      return;
    }
    list.innerHTML = rooms.map((room) => `
      <article class="room-item">
        <div><h3>${escapeHtml(room.name)}</h3><p>Создана: ${new Date(room.created_at).toLocaleString("ru-RU")}</p>
        <div class="room-code-label">КОД: ${escapeHtml(room.code)}</div></div>
        <button class="secondary-btn" data-enter="${escapeHtml(room.code)}">Открыть комнату →</button>
      </article>`).join("");
    list.querySelectorAll("[data-enter]").forEach((button) => {
      button.addEventListener("click", () => openRoomInfo(button.dataset.enter));
    });
  } catch (error) {
    list.innerHTML = `<div class="empty-state panel">${escapeHtml(error.message)}</div>`;
  }
}

let recentRoomsRequest = null;

async function loadRecentRooms() {
  const list = $("recent-room-list");
  if (!list) return;

  // Cancel an older request if the user switches tabs and returns quickly.
  if (recentRoomsRequest) recentRoomsRequest.abort();
  const controller = new AbortController();
  recentRoomsRequest = controller;
  const timeoutId = window.setTimeout(() => controller.abort(), 10000);

  list.innerHTML = '<div class="empty-state">Загружаем историю...</div>';
  try {
    const rooms = await api("/api/rooms/recent", { signal: controller.signal });
    if (controller.signal.aborted) return;
    if (!Array.isArray(rooms)) throw new Error("Сервер вернул некорректный ответ.");

    if (!rooms.length) {
      list.innerHTML = '<div class="empty-state">Ты ещё не заходил в комнаты. Введи код приглашения, чтобы присоединиться.</div>';
      return;
    }
    list.innerHTML = rooms.slice(0, 6).map((room) => `
      <article class="room-item">
        <div><h3>${escapeHtml(room.name)}</h3><p>Последний вход: ${new Date(room.visited_at).toLocaleString("ru-RU")}</p>
        <div class="room-code-label">КОД: ${escapeHtml(room.code)}</div></div>
        <button class="secondary-btn" data-recent-enter="${escapeHtml(room.code)}">Открыть комнату →</button>
      </article>`).join("");
    list.querySelectorAll("[data-recent-enter]").forEach((button) => {
      button.addEventListener("click", () => openRoomInfo(button.dataset.recentEnter));
    });
  } catch (error) {
    if (error.name === "AbortError") {
      list.innerHTML = '<div class="empty-state">История не загрузилась за 10 секунд. Проверь подключение и обнови страницу.</div>';
    } else {
      list.innerHTML = `<div class="empty-state">${escapeHtml(error.message || "Не удалось загрузить историю комнат.")}</div>`;
    }
  } finally {
    window.clearTimeout(timeoutId);
    if (recentRoomsRequest === controller) recentRoomsRequest = null;
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
}

$("join-room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("join-error").textContent = "";
  const code = $("room-code").value.trim().toUpperCase();
  try {
    await api(`/api/rooms/${encodeURIComponent(code)}/join`, { method: "POST" });
    window.location.href = `/room/${code}`;
  } catch (error) {
    $("join-error").textContent = error.message;
  }
});


let selectedRoomCode = null;

async function openRoomInfo(code) {
  const overlay = $("room-info-overlay");
  const title = $("room-info-title");
  const videoTitle = $("room-info-video-title");
  const codeEl = $("room-info-code");
  const videoLink = $("room-info-video-link");
  const error = $("room-info-error");
  selectedRoomCode = code;
  overlay.classList.remove("hidden");
  document.body.classList.add("modal-open");
  title.textContent = "Загрузка комнаты...";
  videoTitle.textContent = "Определяем название видео...";
  codeEl.textContent = code;
  videoLink.removeAttribute("href");
  error.textContent = "";

  try {
    const room = await api(`/api/rooms/${encodeURIComponent(code)}`);
    title.textContent = room.name;
    codeEl.textContent = room.code;
    videoLink.href = room.video_url;
    videoTitle.textContent = await getVideoTitle(room.video_url, room.name);
  } catch (e) {
    title.textContent = "Информация о комнате";
    videoTitle.textContent = "Не удалось получить название видео";
    error.textContent = e.message;
  }
}

async function getVideoTitle(url, fallback) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    let endpoint = null;
    if (host === "youtube.com" || host === "youtu.be" || host.endsWith(".youtube.com")) {
      endpoint = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`;
    } else if (host === "rutube.ru" || host.endsWith(".rutube.ru")) {
      endpoint = `https://rutube.ru/api/oembed/?format=json&url=${encodeURIComponent(url)}`;
    }
    if (endpoint) {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(4500) });
      if (response.ok) {
        const data = await response.json();
        if (data.title) return data.title;
      }
    }
  } catch {}
  return fallback || "Видео по ссылке";
}

function closeRoomInfo() {
  $("room-info-overlay").classList.add("hidden");
  document.body.classList.remove("modal-open");
  selectedRoomCode = null;
}
$("close-room-info").addEventListener("click", closeRoomInfo);
$("room-info-overlay").addEventListener("click", (event) => {
  if (event.target === $("room-info-overlay")) closeRoomInfo();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("room-info-overlay").classList.contains("hidden")) closeRoomInfo();
});
$("copy-room-info-code").addEventListener("click", async () => {
  if (!selectedRoomCode) return;
  try {
    await navigator.clipboard.writeText(selectedRoomCode);
    $("copy-room-info-code").textContent = "Скопировано ✓";
  } catch {
    $("room-info-error").textContent = `Код комнаты: ${selectedRoomCode}`;
  }
});
$("enter-room-from-modal").addEventListener("click", () => {
  if (selectedRoomCode) window.location.href = `/room/${encodeURIComponent(selectedRoomCode)}`;
});


loadProfile();
