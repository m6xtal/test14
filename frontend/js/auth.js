// syncviwer authentication
document.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector("#login-form, #register-form");
  if (!form) return;

  const message = form.querySelector(".form-message");
  const submit = form.querySelector('button[type="submit"]');
  const isRegister = form.id === "register-form";

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (message) message.textContent = "";

    const username = form.querySelector("#username, #reg-username")?.value.trim();
    const password = form.querySelector("#password, #reg-password")?.value;
    const passwordConfirm = form.querySelector("#reg-repeat")?.value;

    if (!username || !password) {
      if (message) message.textContent = "Заполни логин и пароль.";
      return;
    }
    if (isRegister && password !== passwordConfirm) {
      if (message) message.textContent = "Пароли не совпадают.";
      return;
    }

    const oldText = submit?.innerHTML;
    if (submit) {
      submit.disabled = true;
      submit.textContent = "Подождите...";
    }

    try {
      const response = await fetch(isRegister ? "/api/auth/register" : "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(isRegister
          ? { username, password, password_confirm: passwordConfirm }
          : { username, password }),
      });

      const raw = await response.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = { detail: raw }; }

      if (!response.ok) {
        throw new Error(data.detail || `Ошибка сервера (${response.status}).`);
      }

      // Confirm that the browser received the session cookie and can read profile.
      const check = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (!check.ok) throw new Error("Вход выполнен, но сессия не сохранилась. Проверь настройки cookie.");
      window.location.replace("/");
    } catch (error) {
      if (message) message.textContent = error.message || "Не удалось связаться с сервером.";
      else alert(error.message || "Не удалось связаться с сервером.");
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.innerHTML = oldText || (isRegister ? "Создать аккаунт →" : "Авторизоваться →");
      }
    }
  });

  document.querySelectorAll(".show-password").forEach((button) => {
    button.addEventListener("click", () => {
      const input = button.parentElement.querySelector("input");
      if (input) input.type = input.type === "password" ? "text" : "password";
    });
  });
});
