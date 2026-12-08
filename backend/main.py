from __future__ import annotations

import os
import secrets
import string
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from typing import Generator

from fastapi import FastAPI, HTTPException, Request, Response, Depends
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, create_engine, select, text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship, sessionmaker, Session
from itsdangerous import URLSafeTimedSerializer, BadSignature, SignatureExpired
from pwdlib import PasswordHash

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

DATABASE_URL = os.getenv("DATABASE_URL", "postgresql+psycopg://syncviwer:syncviwer_dev_password@db:5432/syncviwer")
SECRET_KEY = os.getenv("SECRET_KEY", "change-this-secret-key-before-deployment")
ADMIN_USERNAME = os.getenv("ADMIN_USERNAME", "admin")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "admin")
COOKIE_NAME = "syncviwer_session"
SESSION_MAX_AGE = 60 * 60 * 24 * 14

engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
serializer = URLSafeTimedSerializer(SECRET_KEY, salt="syncviwer-session")
password_hash = PasswordHash.recommended()

app = FastAPI(title="syncviwer", version="0.1.0")
app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    username: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    avatar_url: Mapped[str | None] = mapped_column(String(500), nullable=True)
    auth_method: Mapped[str] = mapped_column(String(30), default="password")
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class Room(Base):
    __tablename__ = "rooms"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str] = mapped_column(String(12), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(80))
    video_url: Mapped[str] = mapped_column(String(1000), default="")
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    owner: Mapped[User] = relationship()


class RoomMember(Base):
    __tablename__ = "room_members"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    joined_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))


class RoomVisit(Base):
    __tablename__ = "room_visits"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    visited_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), index=True)


class RoomPlayback(Base):
    __tablename__ = "room_playback"
    __table_args__ = (UniqueConstraint("room_id", name="uq_room_playback_room"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    room_id: Mapped[int] = mapped_column(ForeignKey("rooms.id", ondelete="CASCADE"), index=True)
    playing: Mapped[bool] = mapped_column(Boolean, default=False)
    position: Mapped[float] = mapped_column(default=0.0)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)


class PlaybackUpdate(BaseModel):
    action: str = Field(pattern=r"^(play|pause|seek|sync)$")
    position: float = Field(ge=0, le=86400)


class RegisterRequest(BaseModel):
    username: str = Field(min_length=3, max_length=32, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(min_length=6, max_length=128)
    password_confirm: str


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=32)
    password: str = Field(min_length=1, max_length=128)


class RoomCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    video_url: str = Field(min_length=8, max_length=1000)

    @classmethod
    def validate_video_url(cls, value: str) -> str:
        parsed = urlparse(value.strip())
        host = (parsed.hostname or "").lower().removeprefix("www.")
        allowed = ("youtube.com", "youtu.be", "rutube.ru", "vk.com", "vkvideo.ru")
        if parsed.scheme not in ("http", "https") or not any(host == domain or host.endswith("." + domain) for domain in allowed):
            raise ValueError("Поддерживаются только ссылки Rutube, YouTube и VK Видео.")
        return value.strip()

    from pydantic import field_validator
    _validate_video_url = field_validator("video_url")(validate_video_url)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def set_session(response: Response, user: User) -> None:
    token = serializer.dumps({"user_id": user.id})
    response.set_cookie(COOKIE_NAME, token, httponly=True, samesite="lax", secure=os.getenv("COOKIE_SECURE", "0") == "1", max_age=SESSION_MAX_AGE)


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail="Необходим вход в аккаунт.")
    try:
        payload = serializer.loads(token, max_age=SESSION_MAX_AGE)
        user = db.get(User, int(payload["user_id"]))
    except (BadSignature, SignatureExpired, ValueError, KeyError, TypeError):
        raise HTTPException(status_code=401, detail="Сессия истекла. Войдите снова.")
    if not user:
        raise HTTPException(status_code=401, detail="Пользователь не найден.")
    return user


def user_data(user: User) -> dict:
    return {"id": user.id, "username": user.username, "avatar_url": user.avatar_url,
            "auth_method": user.auth_method, "is_admin": user.is_admin}


def room_data(room: Room) -> dict:
    return {"id": room.id, "code": room.code, "name": room.name,
            "video_url": room.video_url, "owner_id": room.owner_id,
            "created_at": room.created_at.isoformat()}


def generate_code(db: Session) -> str:
    alphabet = string.ascii_uppercase + string.digits
    for _ in range(20):
        code = "".join(secrets.choice(alphabet) for _ in range(6))
        if not db.scalar(select(Room).where(Room.code == code)):
            return code
    raise HTTPException(status_code=500, detail="Не удалось создать код комнаты.")


def record_room_visit(db: Session, room: Room, user: User) -> None:
    visit = db.scalar(select(RoomVisit).where(RoomVisit.room_id == room.id, RoomVisit.user_id == user.id))
    if visit is None:
        visit = RoomVisit(room_id=room.id, user_id=user.id)
        db.add(visit)
    else:
        visit.visited_at = datetime.now(timezone.utc)
    db.commit()


def room_member_or_403(db: Session, room: Room, user: User) -> None:
    membership = db.scalar(select(RoomMember).where(
        RoomMember.room_id == room.id, RoomMember.user_id == user.id
    ))
    if membership is None:
        raise HTTPException(status_code=403, detail="Сначала войдите в комнату по коду приглашения.")


def playback_data(state: RoomPlayback | None) -> dict:
    if state is None:
        return {"playing": False, "position": 0.0, "updated_at": datetime.now(timezone.utc).isoformat(),
                "updated_by": None}
    return {"playing": state.playing, "position": state.position,
            "updated_at": state.updated_at.isoformat(), "updated_by": state.updated_by}


@app.on_event("startup")
def startup() -> None:
    Base.metadata.create_all(bind=engine)
    # Add the field to existing PostgreSQL databases without deleting room data.
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE rooms ADD COLUMN IF NOT EXISTS video_url VARCHAR(1000) NOT NULL DEFAULT ''"))
    with SessionLocal() as db:
        admin = db.scalar(select(User).where(User.username == ADMIN_USERNAME))
        if admin is None:
            db.add(User(username=ADMIN_USERNAME, password_hash=password_hash.hash(ADMIN_PASSWORD),
                        auth_method="password", is_admin=True))
            db.commit()


@app.get("/")
def index(request: Request):
    if not request.cookies.get(COOKIE_NAME):
        return FileResponse(FRONTEND_DIR / "login.html")
    return FileResponse(FRONTEND_DIR / "index.html")


@app.get("/login")
def login_page():
    return FileResponse(FRONTEND_DIR / "login.html")


@app.get("/register")
def register_page():
    return FileResponse(FRONTEND_DIR / "register.html")


@app.get("/room/{code}")
def room_page(code: str, request: Request):
    if not request.cookies.get(COOKIE_NAME):
        return FileResponse(FRONTEND_DIR / "login.html")
    return FileResponse(FRONTEND_DIR / "room.html")


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "syncviwer"}


@app.post("/api/auth/register")
def register(payload: RegisterRequest, response: Response, db: Session = Depends(get_db)):
    if payload.password != payload.password_confirm:
        raise HTTPException(status_code=400, detail="Пароли не совпадают.")
    username = payload.username.strip()
    if db.scalar(select(User).where(User.username == username)):
        raise HTTPException(status_code=409, detail="Такой логин уже занят.")
    user = User(username=username, password_hash=password_hash.hash(payload.password), auth_method="password")
    db.add(user)
    db.commit()
    db.refresh(user)
    set_session(response, user)
    return user_data(user)


@app.post("/api/auth/login")
def login(payload: LoginRequest, response: Response, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.username == payload.username.strip()))
    if not user or not password_hash.verify(payload.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Неверный логин или пароль.")
    set_session(response, user)
    return user_data(user)


@app.get("/api/auth/me")
def me(user: User = Depends(current_user)):
    return user_data(user)


@app.post("/api/auth/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE_NAME)
    return {"status": "ok"}


@app.post("/api/rooms")
def create_room(payload: RoomCreateRequest, db: Session = Depends(get_db), user: User = Depends(current_user)):
    room = Room(code=generate_code(db), name=payload.name.strip(), video_url=RoomCreateRequest.validate_video_url(payload.video_url), owner_id=user.id)
    db.add(room)
    db.flush()
    db.add(RoomMember(room_id=room.id, user_id=user.id))
    # Start every newly created room immediately; the creator is the playback owner.
    db.add(RoomPlayback(room_id=room.id, playing=True, position=0.0,
                        updated_at=datetime.now(timezone.utc), updated_by=user.id))
    db.commit()
    db.refresh(room)
    record_room_visit(db, room, user)
    return room_data(room)


@app.get("/api/rooms")
def list_rooms(db: Session = Depends(get_db), user: User = Depends(current_user)):
    stmt = select(Room).join(RoomMember, RoomMember.room_id == Room.id).where(RoomMember.user_id == user.id).order_by(Room.created_at.desc())
    return [room_data(room) for room in db.scalars(stmt).all()]


@app.get("/api/rooms/recent")
def recent_rooms(db: Session = Depends(get_db), user: User = Depends(current_user)):
    stmt = (select(Room, RoomVisit.visited_at)
            .join(RoomVisit, RoomVisit.room_id == Room.id)
            .where(RoomVisit.user_id == user.id)
            .order_by(RoomVisit.visited_at.desc())
            .limit(6))
    return [{**room_data(room), "visited_at": visited_at.isoformat()} for room, visited_at in db.execute(stmt).all()]


@app.post("/api/rooms/{code}/join")
def join_room(code: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    room = db.scalar(select(Room).where(Room.code == code.upper()))
    if not room:
        raise HTTPException(status_code=404, detail="Комната с таким кодом не найдена.")
    membership = db.scalar(select(RoomMember).where(RoomMember.room_id == room.id, RoomMember.user_id == user.id))
    if membership is None:
        db.add(RoomMember(room_id=room.id, user_id=user.id))
        db.commit()
    record_room_visit(db, room, user)
    return room_data(room)


@app.get("/api/rooms/{code}/playback")
def get_room_playback(code: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    room = db.scalar(select(Room).where(Room.code == code.upper()))
    if room is None:
        raise HTTPException(status_code=404, detail="Комната не найдена.")
    room_member_or_403(db, room, user)
    state = db.scalar(select(RoomPlayback).where(RoomPlayback.room_id == room.id))
    return playback_data(state)


@app.post("/api/rooms/{code}/playback")
def update_room_playback(code: str, payload: PlaybackUpdate, db: Session = Depends(get_db),
                         user: User = Depends(current_user)):
    room = db.scalar(select(Room).where(Room.code == code.upper()))
    if room is None:
        raise HTTPException(status_code=404, detail="Комната не найдена.")
    room_member_or_403(db, room, user)
    if room.owner_id != user.id:
        raise HTTPException(status_code=403, detail="Управлять воспроизведением может только создатель комнаты.")
    state = db.scalar(select(RoomPlayback).where(RoomPlayback.room_id == room.id))
    if state is None:
        state = RoomPlayback(room_id=room.id, playing=True, position=0.0)
        db.add(state)
    if payload.action == "play":
        state.playing = True
        state.position = payload.position
    elif payload.action == "pause":
        state.playing = False
        state.position = payload.position
    elif payload.action == "seek":
        state.position = payload.position
    elif payload.action == "sync":
        state.position = payload.position
    state.updated_at = datetime.now(timezone.utc)
    state.updated_by = user.id
    db.commit()
    db.refresh(state)
    return playback_data(state)


@app.get("/api/rooms/{code}")
def get_room(code: str, db: Session = Depends(get_db), user: User = Depends(current_user)):
    room = db.scalar(select(Room).where(Room.code == code.upper()))
    if room is None:
        raise HTTPException(status_code=404, detail="Комната с таким кодом не найдена.")
    membership = db.scalar(select(RoomMember).where(
        RoomMember.room_id == room.id, RoomMember.user_id == user.id
    ))
    if membership is None:
        raise HTTPException(status_code=403, detail="Сначала войдите в комнату по коду приглашения.")
    record_room_visit(db, room, user)
    return room_data(room)
