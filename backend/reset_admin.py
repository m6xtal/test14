
from sqlalchemy import select
from backend.main import SessionLocal, User, password_hash, ADMIN_USERNAME

with SessionLocal() as db:
    user = db.scalar(select(User).where(User.username == ADMIN_USERNAME))

    if user is None:
        user = User(
            username=ADMIN_USERNAME,
            password_hash=password_hash.hash("admin"),
            auth_method="password",
            is_admin=True,
        )
        db.add(user)
        print("Создан пользователь admin.")
    else:
        user.password_hash = password_hash.hash("admin")
        user.is_admin = True
        print("Пароль пользователя admin сброшен.")

    db.commit()

print("Готово: admin / admin")
