// MCCB ManagerのHTTPサーバー。SQLite永続化、依頼割当、SPA配信を担当する。
import { AsyncLocalStorage } from "node:async_hooks";
import express from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { BACKUP_FILE_PATTERN, createMccbStore, listBackupFiles } from "./dbStore.js";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_CHILD_CARD_COUNT,
  DEFAULT_MAX_SIZE,
  DEFAULT_ROOMS,
  LOG_TYPES,
  normalizeLogs,
} from "./src/shared/appConstants.js";
import {
  DEFAULT_CATEGORY_COLOR_KEYS,
  normalizeCategoryColors,
} from "./src/shared/categoryColorUtils.js";
import { applyMccbChanges, countBorrowedCards } from "./src/shared/mccbViewUtils.js";
import {
  DEFAULT_KIOSK_SLEEP_SETTINGS,
  describeKioskSleepPolicy,
  formatKioskSleepPolicyText,
  normalizeKioskSleepSettings,
  pruneExpiredExceptions,
  resolveKioskSleepPolicy,
} from "./src/shared/kioskSleepSettings.js";
import {
  cloneMccbListForMutation,
  createRequestAssignmentService,
  getChangedMccbs,
  hasBorrowedChildCard,
  preservePowerStateForRequestChanges,
  renameReservedCardWorker,
} from "./server/requestAssignmentService.js";

const app = express();
// nginx(同じ端末)経由で受けるので、req.ip を X-Forwarded-For の接続元にする
app.set("trust proxy", "loopback");

// MCCB Manager の本番サーバー入口。
// 静的配信、SQLite 永続化、API ルート、依頼発行時の子札予約をまとめる。
// --- ミドルウェア設定 ---
// 大きな本文（地図画像・CSV 取込・DB 操作）は管理 API だけに許し、誰でも呼べる API は小さく抑える。
const largeJson = express.json({ limit: "50mb" });
const smallJson = express.json({ limit: "1mb" });
app.use((req, res, next) => (req.path.startsWith("/api/admin/") ? largeJson : smallJson)(req, res, next));
app.disable("x-powered-by");

// どの端末からの操作かを操作ログに残すため、リクエストごとに接続元 IP を持ち回る。
const requestContext = new AsyncLocalStorage();
app.use((req, res, next) => requestContext.run({ ip: String(req.ip || "").replace(/^::ffff:/, "") }, next));

// ESモジュール環境用の __dirname 互換定義
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.join(__dirname, "data");
const BACKUP_DIR = path.join(DATA_DIR, "backups");
const DB_PATH = process.env.MCCB_DB_PATH || path.join(DATA_DIR, "mccb_data.sqlite");
const HOST = process.env.HOST || process.env.MCCB_SERVER_BIND_HOST || "0.0.0.0";
const PORT = process.env.PORT || 5000;
const BACKUP_MAX_FILES = Number(process.env.MCCB_BACKUP_MAX_FILES || 10);
const AUTO_BACKUP_ENABLED = process.env.MCCB_AUTO_BACKUP_ENABLED !== "0";
const AUTO_BACKUP_ON_START = process.env.MCCB_AUTO_BACKUP_ON_START !== "0";
const AUTO_BACKUP_INTERVAL_MS = Number(
  process.env.MCCB_AUTO_BACKUP_INTERVAL_MS || 24 * 60 * 60 * 1000,
);
const ADMIN_PASSWORD = process.env.MCCB_ADMIN_PASSWORD || "admin";
// 本番で初期パスワードのまま動くと、LAN の誰でも管理者になれるため起動させない。
if (process.env.NODE_ENV === "production" && ADMIN_PASSWORD === "admin") {
  console.error(
    "MCCB_ADMIN_PASSWORD が未設定か初期値(admin)です。/etc/mccb-manager.env に設定してください。",
  );
  process.exit(1);
}
const ADMIN_COOKIE = "mccb_admin";
const WAL_CHECKPOINT_INTERVAL_MS = Number(
  process.env.MCCB_WAL_CHECKPOINT_INTERVAL_MS || 10 * 60 * 1000,
);

function ensureDefaultDatabasePath() {
  if (process.env.MCCB_DB_PATH) return;

  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const createDefaultChildCards = () =>
  Array.from({ length: DEFAULT_CHILD_CARD_COUNT }, (_, i) => ({
    id: i + 1,
    isBorrowed: false,
    workerName: "",
  }));

const createMccbId = (suffix = "") =>
  `MCCB-${Date.now()}${suffix !== "" ? `-${suffix}` : ""}`;

const normalizeMccbForCreate = (mccb, suffix = "") => ({
  ...mccb,
  id: mccb?.id || createMccbId(suffix),
  room: mccb?.room || DEFAULT_ROOMS[0],
  category: mccb?.category || DEFAULT_CATEGORIES[0],
  name: mccb?.name || "",
  isPowerOff: !!mccb?.isPowerOff,
  isFavorite: !!mccb?.isFavorite,
  childCards: Array.isArray(mccb?.childCards)
    ? mccb.childCards
    : createDefaultChildCards(),
});

// マスタデータ初期化用デフォルト値
const DEFAULT_MCCB = [
  {
    id: "SAMPLE-1",
    room: DEFAULT_ROOMS[0],
    category: DEFAULT_CATEGORIES[0],
    name: "No.1加熱炉 送風ファン用MCCB",
    isPowerOff: false,
    isFavorite: false,
    childCards: createDefaultChildCards(),
  },
];

const DEFAULT_DATA = {
  mccbList: DEFAULT_MCCB,
  rooms: DEFAULT_ROOMS,
  categories: DEFAULT_CATEGORIES,
  categoryColors: normalizeCategoryColors(DEFAULT_CATEGORIES, DEFAULT_CATEGORY_COLOR_KEYS),
  logs: [{ id: "INIT", timestamp: getTimestamp(), type: LOG_TYPES.SYSTEM, message: "システムログ機能が初期化されました。" }],
  logSettings: { maxSize: DEFAULT_MAX_SIZE },
  requests: [],
  draftRequests: [],
  deviceGroups: [],
  requestHistory: [],
  historySettings: { maxSize: DEFAULT_MAX_SIZE },
  kioskSleepSettings: DEFAULT_KIOSK_SLEEP_SETTINGS,
};

// ==========================================
// 1. フック外の共通ユーティリティ関数群
// ==========================================

/** サーバーログ用のタイムスタンプ文字列を生成 */
function getTimestamp() {
  const now = new Date();
  return `${now.getFullYear()}-${(now.getMonth() + 1).toString().padStart(2, "0")}-${now.getDate().toString().padStart(2, "0")} ${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}:${now.getSeconds().toString().padStart(2, "0")}`;
}

/** サーバーマシーンのローカルIPアドレス（IPv4）を自動検出 */
function getLocalIpAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      // family が IPv4 かつローカルホスト（internal）でない実アドレスを抽出
      if ((net.family === "IPv4" || net.family === 4) && !net.internal) {
        return net.address;
      }
    }
  }
  return "localhost";
}

function createUpdatedLogs(type, message, currentLogs, maxSize) {
  // 新しいログを先頭へ積み、管理設定の上限を超えた古い項目を切り捨てる。
  const newLog = {
    id: `LOG-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    timestamp: getTimestamp(),
    type,
    message,
  };
  return [newLog, ...normalizeLogs(currentLogs)].slice(0, maxSize);
}

// 現在のログと保持件数設定を読み、新しいログを先頭に積んだ配列を返す。保存は呼び出し側で行う。
function appendLog(type, message) {
  const ip = requestContext.getStore()?.ip;
  return createUpdatedLogs(
    type,
    ip ? `${message}（端末: ${ip}）` : message,
    store.readCollection("logs"),
    store.readCollection("logSettings")?.maxSize || DEFAULT_MAX_SIZE,
  );
}

/** 依頼で確保した子札 1 枚を解放する */
// 現場で別作業者が手動貸出した札を奪わないよう、使用者名が一致する札だけを戻す。
function releaseReservedCard(mccbList, reserveInfo, workerName) {
  if (!reserveInfo?.actualMccbId || !reserveInfo?.cardNo) return mccbList;

  return mccbList.map((mccb) => {
    if (mccb.id !== reserveInfo.actualMccbId || !Array.isArray(mccb.childCards)) {
      return mccb;
    }

    const cardIdx = mccb.childCards.findIndex(
      (card) => card.id === reserveInfo.cardNo,
    );
    if (cardIdx === -1) return mccb;

    const card = mccb.childCards[cardIdx];
    if (card.workerName !== workerName) return mccb;

    const updatedCards = [...mccb.childCards];
    updatedCards[cardIdx] = { ...card, isBorrowed: false, workerName: "" };
    return { ...mccb, childCards: updatedCards };
  });
}

function createIssueRequestFromDraft(draftRequest) {
  return {
    ...draftRequest,
    id: resolveRequestId(),
    timestamp: getTimestamp(),
  };
}

function createMccbChangeLog(before, after) {
  // 1回の保存で変わった項目だけを列挙し、操作履歴を読みやすくする。
  const changeDetails = [];
  let logType = LOG_TYPES.MASTER_UPDATE;

  if (before.room !== after.room) {
    changeDetails.push(`電気室: ${before.room} → ${after.room}`);
  }

  if (before.category !== after.category) {
    changeDetails.push(`区分: ${before.category} → ${after.category}`);
  }

  if (before.name !== after.name) {
    changeDetails.push(`設備名: ${before.name} → ${after.name}`);
  }

  const formatLocation = (location) =>
    location?.panelId
      ? [location.floor, location.panelId, location.section].filter(Boolean).join(" ")
      : "未登録";
  if (formatLocation(before.location) !== formatLocation(after.location)) {
    changeDetails.push(
      `場所: ${formatLocation(before.location)} → ${formatLocation(after.location)}`,
    );
  }

  if (before.isFavorite !== after.isFavorite) {
    changeDetails.push(
      `お気に入り${after.isFavorite ? "登録しました。" : "解除しました。"}`,
    );
  }

  if (before.isPowerOff !== after.isPowerOff) {
    changeDetails.push(
      `${after.isPowerOff ? "🔴停電しました。" : "🟢送電しました。"}`,
    );
    logType = LOG_TYPES.OPERATION;
  }

  const beforeBorrowed = countBorrowedCards(before);
  const afterBorrowed = countBorrowedCards(after);
  if (beforeBorrowed !== afterBorrowed) {
    logType = LOG_TYPES.CARD_LOAN;
    changeDetails.push(`貸出札: ${beforeBorrowed}枚 → ${afterBorrowed}枚`);
  }

  if (changeDetails.length === 0) {
    return null;
  }

  return {
    type: logType,
    message: `【${before.room} / ${before.name}】${changeDetails.join(" / ")}`,
  };
}

function mergeMccbMasterFields(incomingList, allowedFields) {
  // CSV取込では許可したマスター項目だけを更新し、稼働状態や子札状態を保持する。
  const currentById = new Map(store.readAll().mccbList.map((mccb) => [mccb.id, mccb]));
  return incomingList.map((incoming) => {
    const current = currentById.get(incoming.id);
    if (!current) return incoming;

    return allowedFields.reduce(
      (merged, field) =>
        Object.prototype.hasOwnProperty.call(incoming, field)
          ? { ...merged, [field]: incoming[field] }
          : merged,
      current,
    );
  });
}

ensureDefaultDatabasePath();

// store は全 API の単一の永続化境界。DB 直接操作は dbStore.js に閉じ込める。
const store = createMccbStore({
  dbPath: DB_PATH,
  defaults: DEFAULT_DATA,
});

// 停電依頼の札割当ロジックはサービスへ分離し、API層を薄く保つ。
const requestAssignmentService = createRequestAssignmentService({ store });

function normalizeStoredLogs() {
  const currentLogs = store.readCollection("logs");
  const normalizedLogs = normalizeLogs(currentLogs);
  if (JSON.stringify(currentLogs) !== JSON.stringify(normalizedLogs)) {
    store.writeCollection("logs", normalizedLogs);
  }
}

normalizeStoredLogs();
store.checkpointWal({ force: true, mode: "TRUNCATE" });

// WAL を定期 checkpoint し、Raspberry Pi の常時運用でも DB ファイル肥大を抑える。
const walCheckpointTimer = setInterval(() => {
  store.checkpointWal({ mode: "PASSIVE" });
}, WAL_CHECKPOINT_INTERVAL_MS);
walCheckpointTimer.unref?.();

let httpServer = null;

const listDatabaseBackups = () => listBackupFiles(BACKUP_DIR);

function resolveBackupPath(fileName) {
  const requestedFileName = String(fileName || "");
  const safeFileName = path.basename(requestedFileName);
  // 復旧 API はファイル名だけを受け付け、ディレクトリ traversal を防ぐ。
  if (
    safeFileName !== requestedFileName ||
    !BACKUP_FILE_PATTERN.test(safeFileName)
  ) {
    throw new Error("復旧対象のバックアップファイル名が不正です。");
  }

  const backupPath = path.join(BACKUP_DIR, safeFileName);
  if (!fs.existsSync(backupPath)) {
    throw new Error("復旧対象のバックアップファイルが見つかりません。");
  }

  return backupPath;
}

function createDatabaseBackup(reason = "手動") {
  const backup = store.createBackup({
    backupDir: BACKUP_DIR,
    maxFiles: BACKUP_MAX_FILES,
  });
  const logs = appendLog(
    LOG_TYPES.SYSTEM,
    `${reason}DBバックアップを作成しました: ${backup.fileName}`,
  );
  store.writeCollection("logs", logs);

  return {
    backup,
    logs,
    version: store.getVersion(),
  };
}

function restoreDatabaseBackup(fileName) {
  const backupPath = resolveBackupPath(fileName);
  // 一時コピーを読み、バックアップ本体の中身と更新日時（一覧の並び・世代削除の基準）を変えない。
  const readPath = path.join(os.tmpdir(), `mccb-restore-${Date.now()}.sqlite`);
  fs.copyFileSync(backupPath, readPath);
  const backupStore = createMccbStore({
    dbPath: readPath,
    defaults: DEFAULT_DATA,
    // 設備0件のバックアップにサンプル設備や既定値を書き込まない。
    seedDefaults: false,
  });
  let backupData;

  try {
    backupData = backupStore.readAll();
  } finally {
    backupStore.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(`${readPath}${suffix}`, { force: true });
    }
  }

  // 復旧前の現行 DB も残し、誤復旧時に戻せる逃げ道を確保する。
  const rollbackBackup = store.createBackup({
    backupDir: BACKUP_DIR,
    maxFiles: BACKUP_MAX_FILES,
  });
  const maxLogSize = backupData.logSettings?.maxSize || DEFAULT_MAX_SIZE;
  const logs = createUpdatedLogs(
    LOG_TYPES.SYSTEM,
    `DBをバックアップから復旧しました: ${fileName}（復旧前バックアップ: ${rollbackBackup.fileName}）`,
    backupData.logs,
    maxLogSize,
  );
  const saved = store.saveAll({ ...backupData, logs });

  return {
    data: { ...saved, logs },
    restoredFrom: fileName,
    rollbackBackup,
    backups: listDatabaseBackups(),
    version: store.getVersion() || saved.version,
  };
}

const backupTimers = [];
if (AUTO_BACKUP_ENABLED) {
  if (AUTO_BACKUP_ON_START) {
    const startupBackupTimer = setTimeout(() => {
      try {
        createDatabaseBackup("起動時自動");
      } catch (error) {
        console.error("起動時DBバックアップ作成失敗:", error);
      }
    }, 3000);
    startupBackupTimer.unref?.();
    backupTimers.push(startupBackupTimer);
  }

  const autoBackupTimer = setInterval(() => {
    try {
      createDatabaseBackup("定期自動");
    } catch (error) {
      console.error("定期DBバックアップ作成失敗:", error);
    }
  }, AUTO_BACKUP_INTERVAL_MS);
  autoBackupTimer.unref?.();
  backupTimers.push(autoBackupTimer);
}

function shutdown(signal) {
  console.log(`\n${signal} を受信したため、SQLiteを安全に終了します。`);
  clearInterval(walCheckpointTimer);
  backupTimers.forEach((timer) => clearInterval(timer));
  const closeStoreAndExit = () => {
    store.close();
    process.exit(0);
  };

  if (httpServer) {
    httpServer.close(closeStoreAndExit);
    return;
  }

  closeStoreAndExit();
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

// ==========================================
// 2. API エンドポイントの定義
// ==========================================

// shortcut: 管理者セッションはメモリだけで持つ。サーバー再起動で管理者は入り直しが必要。
// 共用 PC で入りっぱなしにならないよう、操作が途切れて 30 分たったら無効にする（token → 期限）。
const ADMIN_IDLE_MS = 30 * 60 * 1000;
const adminSessions = new Map();

const sha256 = (value) => crypto.createHash("sha256").update(String(value ?? "")).digest();
const isAdminPassword = (input) => crypto.timingSafeEqual(sha256(input), sha256(ADMIN_PASSWORD));
const readAdminToken = (req) =>
  req.headers.cookie?.match(/(?:^|;\s*)mccb_admin=([^;]+)/)?.[1];

// 管理系の書き込みは、パスワードで入った端末だけに許可する。
// SameSite=Strict の cookie なので、他サイトのページから呼ばれても通らない。
function requireAdmin(req, res, next) {
  const token = readAdminToken(req);
  const now = Date.now();
  for (const [key, expiresAt] of adminSessions) if (expiresAt <= now) adminSessions.delete(key);
  if (adminSessions.has(token)) {
    adminSessions.set(token, now + ADMIN_IDLE_MS);
    return next();
  }
  res.status(401).json({ error: "管理者ログインが必要です。管理者モードに入り直してください。" });
}

// 総当たり対策: 同じ端末で続けて間違えたら、しばらくログインを受け付けない。
// shortcut: 失敗記録はメモリだけで持つ。LAN 内の少数端末向けで、外部公開するなら専用の仕組みに替える。
const LOGIN_MAX_FAILURES = 5;
const LOGIN_LOCK_MS = 5 * 60 * 1000;
const loginFailures = new Map();

app.post("/api/admin/login", (req, res) => {
  const now = Date.now();
  const failure = loginFailures.get(req.ip);
  if (failure && now - failure.at > LOGIN_LOCK_MS) loginFailures.delete(req.ip);
  else if (failure?.count >= LOGIN_MAX_FAILURES) {
    return res.status(429).json({
      error: "パスワードを続けて間違えたため、5分ほど待ってからもう一度入れてください。",
    });
  }
  if (!isAdminPassword(req.body?.password)) {
    loginFailures.set(req.ip, { count: (loginFailures.get(req.ip)?.count ?? 0) + 1, at: now });
    return res.status(401).json({ error: "パスワードが正しくありません。" });
  }
  loginFailures.delete(req.ip);
  const token = crypto.randomUUID();
  adminSessions.set(token, Date.now() + ADMIN_IDLE_MS);
  // nginx 経由（HTTPS）では Secure を付け、HTTP へは cookie を送らせない。
  res.cookie(ADMIN_COOKIE, token, { httpOnly: true, sameSite: "strict", path: "/api", secure: req.secure });
  res.json({ status: "success" });
});

app.post("/api/admin/logout", (req, res) => {
  adminSessions.delete(readAdminToken(req));
  res.clearCookie(ADMIN_COOKIE, { path: "/api" });
  res.json({ status: "success" });
});

// 一覧・設定の読み取りは通常画面の初期表示でも使うため、書き込みだけを保護する。
app.use("/api/admin", (req, res, next) =>
  req.method === "GET" ? next() : requireAdmin(req, res, next),
);

// 発行中の依頼は、作業者名と作業内容がそろっていることを必須にする（仮発行は途中保存なので対象外）。
const findMissingRequestField = ({ workerName, workContent }) => {
  if (typeof workerName !== "string" || !workerName.trim()) return "作業者名を入力してください。";
  if (typeof workContent !== "string" || !workContent.trim()) return "作業内容を入力してください。";
  return null;
};

// 依頼として保存するのは、この入力項目だけ。ID・日時・割当結果などはサーバーで決める。
const REQUEST_TEXT_MAX = 500;
const REQUEST_TARGET_MAX = 1000;
const isShortString = (value, max = REQUEST_TEXT_MAX) => typeof value === "string" && value.length <= max;
const readRequestInput = (body) => {
  const { workerName = "", workContent = "", targetMccbIds, dummyNames = {} } = body || {};
  if (
    !isShortString(workerName) ||
    !isShortString(workContent) ||
    !Array.isArray(targetMccbIds) ||
    targetMccbIds.length > REQUEST_TARGET_MAX ||
    !targetMccbIds.every((id) => isShortString(id, 100)) ||
    !dummyNames || typeof dummyNames !== "object" || Array.isArray(dummyNames)
  ) {
    return null;
  }
  const targetIds = [...new Set(targetMccbIds)];
  const cleanDummyNames = Object.fromEntries(
    targetIds
      .filter((id) => Object.hasOwn(dummyNames, id) && isShortString(dummyNames[id], 100))
      .map((id) => [id, dummyNames[id]]),
  );
  return { workerName, workContent, targetMccbIds: targetIds, dummyNames: cleanDummyNames };
};
// プレビューで見せた番号を使えるよう、形式が正しく未使用の依頼番号だけを受け入れる。
const resolveRequestId = (requestedId) => {
  const usedIds = new Set([
    ...(store.readCollection("requests") || []),
    ...(store.readCollection("requestHistory") || []),
  ].map((request) => request?.id));
  if (/^REQ-\d{13}$/.test(String(requestedId)) && !usedIds.has(requestedId)) return requestedId;
  let id = `REQ-${Date.now()}`;
  for (let n = Date.now(); usedIds.has(id); id = `REQ-${++n}`);
  return id;
};

/** 設備マスタ＆ステータスデータの取得 (GET) */
// 初期表示・定期同期用の読取API。core指定時は大きな履歴データを省略する。
app.get("/api/mccb", (req, res) => {
  try {
    const data = req.query.core === "1" ? store.readCoreData() : store.readAll();
    res.json({ ...data, logs: normalizeLogs(data.logs) });
  } catch (error) {
    console.error("SQLiteデータ読み込み失敗:", error);
    res.status(500).json({ error: "サーバーデータの読み込みに失敗しました。" });
  }
});

/** データ変更有無だけを確認する軽量エンドポイント */
app.get("/api/mccb/version", (req, res) => {
  try {
    res.json({ version: store.getVersion() });
  } catch (error) {
    console.error("SQLiteバージョン読み込み失敗:", error);
    res.status(500).json({ error: "サーバーデータの更新番号取得に失敗しました。" });
  }
});

/** システムログのページ取得 */
app.get("/api/logs", (req, res) => {
  try {
    res.json(
      store.readCollectionPage(
        "logs",
        Number(req.query.page || 1),
        Number(req.query.pageSize || 50),
      ),
    );
  } catch (error) {
    console.error("ログページ読み込み失敗:", error);
    res.status(500).json({ error: "ログ履歴の読み込みに失敗しました。" });
  }
});

/** 完了済み依頼履歴のページ取得 */
app.get("/api/request-history", (req, res) => {
  try {
    res.json(
      store.readCollectionPage(
        "requestHistory",
        Number(req.query.page || 1),
        Number(req.query.pageSize || 20),
      ),
    );
  } catch (error) {
    console.error("依頼履歴ページ読み込み失敗:", error);
    res.status(500).json({ error: "依頼履歴の読み込みに失敗しました。" });
  }
});

/** SQLite DBの手動バックアップ */
// DBバックアップの作成・一覧・復旧は管理画面専用のAPIとしてまとめる。
app.post("/api/admin/backups", (req, res) => {
  try {
    const { backup, logs, version } = createDatabaseBackup("手動");

    res.json({
      status: "success",
      backup,
      logs,
      version,
    });
  } catch (error) {
    console.error("DBバックアップ作成失敗:", error);
    res.status(500).json({ error: "DBバックアップの作成に失敗しました" });
  }
});

/** SQLite DBバックアップ一覧 */
app.get("/api/admin/backups", requireAdmin, (req, res) => {
  try {
    res.json({
      status: "success",
      backups: listDatabaseBackups(),
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("DBバックアップ一覧取得失敗:", error);
    res.status(500).json({ error: "DBバックアップ一覧の取得に失敗しました" });
  }
});

/** SQLite DBをバックアップから復旧 */
app.post("/api/admin/backups/restore", (req, res) => {
  try {
    const fileName = req.body?.fileName;
    const result = restoreDatabaseBackup(fileName);

    res.json({
      status: "success",
      ...result,
    });
  } catch (error) {
    console.error("DBバックアップ復旧失敗:", error);
    res.status(500).json({
      error: error.message || "DBバックアップからの復旧に失敗しました",
    });
  }
});

/** CSV取込による設備マスタ一括上書き */
// CSV解析後のマスター一覧を受け取り、許可フィールドだけを一括反映する。
app.post("/api/admin/mccb-import", (req, res) => {
  try {
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : null;
    if (!entries) {
      return res.status(400).json({ error: "CSV取込データが不正です。" });
    }

    const current = store.readAll();
    const mccbList = entries.map((mccb, index) =>
      normalizeMccbForCreate(mccb, index),
    );
    const deviceGroups = Array.isArray(current.deviceGroups)
      ? current.deviceGroups.map((group) => ({ ...group, mccbIds: [] }))
      : [];
    const saved = store.saveAll({ ...current, mccbList, deviceGroups });
    const logs = appendLog(
      LOG_TYPES.MASTER_CREATE,
      `CSVから ${mccbList.length} 件の設備データが一括上書きインポートされ、設備グループの紐づけが初期化されました。`,
    );
    store.writeCollection("logs", logs);

    res.json({
      status: "success",
      mccbList: saved.mccbList,
      deviceGroups: saved.deviceGroups,
      logs,
      version: store.getVersion() || saved.version,
    });
  } catch (error) {
    console.error("CSV設備取込失敗:", error);
    res.status(500).json({ error: "CSV設備データの取り込みに失敗しました" });
  }
});

// 設備の名称・電気室・区分・地図上の場所はマスター情報なので、管理者だけが変えられる。
const MCCB_ADMIN_FIELDS = ["room", "category", "name", "location"];

/** 設備1件のみの軽量更新 (PATCH) */
// MCCBの通常更新と停送電専用更新を分け、頻出操作の送受信量を抑える。
app.patch("/api/mccb/:id", (req, res, next) => {
  const changes = req.body?.changes;
  if (changes && typeof changes === "object" && MCCB_ADMIN_FIELDS.some((field) => Object.hasOwn(changes, field))) {
    return requireAdmin(req, res, next);
  }
  next();
}, (req, res) => {
  try {
    const changes = req.body?.changes;
    if (!changes || typeof changes !== "object") {
      return res.status(400).json({ error: "設備の更新内容が不正です。" });
    }

    const current = store.readMccb(req.params.id);
    if (!current) {
      return res.status(404).json({ error: "更新対象の設備が見つかりません。" });
    }

    const cardChange = changes.childCard;
    if (cardChange) {
      const card = current.childCards.find((item) => item.id === cardChange.id);
      if (!card) {
        return res.status(400).json({ error: "操作対象の子札が見つかりません。" });
      }
      // 別端末で先に貸し出された札を、古い画面から上書きで奪わない。
      if (cardChange.isBorrowed && card.isBorrowed && card.workerName !== cardChange.workerName) {
        return res.status(409).json({
          error: `子札 No.${card.id} は既に ${card.workerName || "別の作業者"} さんが使用中です。`,
        });
      }
    }

    const result = store.updateMccb(applyMccbChanges(current, changes));
    if (!result) {
      return res.status(404).json({ error: "更新対象の設備が見つかりません。" });
    }

    const changeLog = createMccbChangeLog(result.before, result.after);
    let logs = store.readCollection("logs");

    if (changeLog) {
      logs = appendLog(
        changeLog.type,
        changeLog.message,
      );
      store.writeCollection("logs", logs);
    }

    res.json({
      status: "success",
      mccb: result.after,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("SQLite設備更新失敗:", error);
    res.status(500).json({ error: "設備データの更新に失敗しました" });
  }
});

/** 設備の停電・送電状態のみを更新する専用API */
app.patch("/api/mccb/:id/power", (req, res) => {
  try {
    const nextIsPowerOff = req.body?.isPowerOff;
    if (typeof nextIsPowerOff !== "boolean") {
      return res.status(400).json({ error: "停電・送電状態が不正です。" });
    }

    const target = store.readMccb(req.params.id);
    if (!target) {
      return res.status(404).json({ error: "更新対象の設備が見つかりません。" });
    }

    if (!nextIsPowerOff && hasBorrowedChildCard(target)) {
      return res.status(409).json({ error: "未返却の子札があるため送電できません。" });
    }

    if (target.isPowerOff === nextIsPowerOff) {
      return res.json({
        status: "success",
        mccb: target,
        logs: normalizeLogs(store.readCollection("logs")),
        version: store.getVersion(),
      });
    }

    const result = store.updateMccb({ ...target, isPowerOff: nextIsPowerOff });
    if (!result) {
      return res.status(404).json({ error: "更新対象の設備が見つかりません。" });
    }

    const changeLog = createMccbChangeLog(result.before, result.after);
    let logs = store.readCollection("logs");
    if (changeLog) {
      logs = appendLog(
        changeLog.type,
        changeLog.message,
      );
      store.writeCollection("logs", logs);
    }

    res.json({
      status: "success",
      mccb: result.after,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("SQLite設備停電・送電更新失敗:", error);
    res.status(500).json({ error: "停電・送電状態の更新に失敗しました" });
  }
});

/** 設備マスタ1件の新規登録 */
app.post("/api/mccbs", requireAdmin, (req, res) => {
  try {
    const mccb = normalizeMccbForCreate(req.body?.mccb);
    if (!mccb.name) {
      return res.status(400).json({ error: "設備データが不正です。" });
    }

    const result = store.createMccb(mccb);
    const logs = appendLog(
      LOG_TYPES.MASTER_CREATE,
      `設備「${mccb.name}」が登録されました。`,
    );
    store.writeCollection("logs", logs);

    res.json({
      status: "success",
      mccb: result.mccb,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("設備登録失敗:", error);
    res.status(500).json({ error: "設備データの登録に失敗しました" });
  }
});

/** 設備マスタ1件の削除 */
app.delete("/api/mccbs/:id", requireAdmin, (req, res) => {
  try {
    const result = store.deleteMccb(req.params.id);
    if (!result) {
      return res.status(404).json({ error: "削除対象の設備が見つかりません。" });
    }

    const logs = appendLog(
      LOG_TYPES.MASTER_DELETE,
      `設備「${result.deleted.name}」が削除されました。`,
    );
    store.writeCollection("logs", logs);

    res.json({
      status: "success",
      deletedId: result.deleted.id,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("設備削除失敗:", error);
    res.status(500).json({ error: "設備データの削除に失敗しました" });
  }
});

/** 電気室マスター更新 */
// 管理マスターの変更は、関連するMCCB項目も同じリクエスト内で追従させる。
app.patch("/api/admin/rooms", (req, res) => {
  try {
    const rooms = Array.isArray(req.body?.rooms) ? req.body.rooms : null;
    const mccbList = Array.isArray(req.body?.mccbList) ? req.body.mccbList : null;
    if (!rooms || !mccbList) {
      return res.status(400).json({ error: "電気室マスター更新データが不正です。" });
    }

    const mergedMccbList = mergeMccbMasterFields(mccbList, ["room"]);
    store.transaction(() => {
      store.writeMccbs(mergedMccbList);
      store.writeCollection("rooms", rooms);
    });
    res.json({ status: "success", rooms, mccbList: mergedMccbList, version: store.getVersion() });
  } catch (error) {
    console.error("電気室マスター更新失敗:", error);
    res.status(500).json({ error: "電気室マスターの更新に失敗しました" });
  }
});

/** 区分マスター更新 */
app.patch("/api/admin/categories", (req, res) => {
  try {
    const categories = Array.isArray(req.body?.categories) ? req.body.categories : null;
    const mccbList = Array.isArray(req.body?.mccbList) ? req.body.mccbList : null;
    const incomingCategoryColors =
      req.body?.categoryColors && typeof req.body.categoryColors === "object"
        ? req.body.categoryColors
        : store.readCollection("categoryColors");
    if (!categories || !mccbList) {
      return res.status(400).json({ error: "区分マスター更新データが不正です。" });
    }

    const categoryColors = normalizeCategoryColors(categories, incomingCategoryColors);
    const mergedMccbList = mergeMccbMasterFields(mccbList, ["category"]);
    store.transaction(() => {
      store.writeMccbs(mergedMccbList);
      store.writeCollections({ categories, categoryColors });
    });
    res.json({
      status: "success",
      categories,
      categoryColors,
      mccbList: mergedMccbList,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("区分マスター更新失敗:", error);
    res.status(500).json({ error: "区分マスターの更新に失敗しました" });
  }
});

/** 区分色マスター更新 */
app.patch("/api/admin/category-colors", (req, res) => {
  try {
    const categoryColors =
      req.body?.categoryColors && typeof req.body.categoryColors === "object"
        ? req.body.categoryColors
        : null;
    if (!categoryColors) {
      return res.status(400).json({ error: "区分色マスター更新データが不正です。" });
    }

    const categories = store.readCollection("categories");
    const normalizedCategoryColors = normalizeCategoryColors(categories, categoryColors);
    store.writeCollection("categoryColors", normalizedCategoryColors);

    const logs = appendLog(
      LOG_TYPES.MASTER_UPDATE,
      "区分マスターの表示色を更新しました。",
    );
    store.writeCollection("logs", logs);

    res.json({
      status: "success",
      categoryColors: normalizedCategoryColors,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("区分色マスター更新失敗:", error);
    res.status(500).json({ error: "区分色マスターの更新に失敗しました" });
  }
});

/** 設備グループマスター更新 */
app.patch("/api/admin/device-groups", (req, res) => {
  try {
    const deviceGroups = Array.isArray(req.body?.deviceGroups)
      ? req.body.deviceGroups
      : null;
    if (!deviceGroups) {
      return res.status(400).json({ error: "設備グループ更新データが不正です。" });
    }

    store.writeCollection("deviceGroups", deviceGroups);
    let logs = null;
    if (req.body?.logMessage) {
      logs = appendLog(
        req.body.logType || LOG_TYPES.MASTER_UPDATE,
        req.body.logMessage,
      );
      store.writeCollection("logs", logs);
    }
    res.json({ status: "success", deviceGroups, logs, version: store.getVersion() });
  } catch (error) {
    console.error("設備グループ更新失敗:", error);
    res.status(500).json({ error: "設備グループの更新に失敗しました" });
  }
});

/** ログ保持設定・ログクリア */
app.patch("/api/admin/logs", (req, res) => {
  try {
    const action = req.body?.action;
    const currentLogs = store.readCollection("logs");
    const currentSettings = store.readCollection("logSettings");
    let logs = currentLogs;
    let logSettings = currentSettings;

    if (action === "clear") {
      logs = [
        {
          id: `LOG-${Date.now()}`,
          timestamp: getTimestamp(),
          type: LOG_TYPES.SYSTEM,
          message: "ログ履歴がクリアされました。",
        },
      ];
    } else if (action === "setMaxSize") {
      const maxSize = Number(req.body?.maxSize);
      if (!maxSize) {
        return res.status(400).json({ error: "ログ保持件数が不正です。" });
      }
      logSettings = { ...currentSettings, maxSize };
      logs = createUpdatedLogs(
        LOG_TYPES.SYSTEM,
        "ログ保持件数変更",
        currentLogs.slice(0, maxSize),
        maxSize,
      );
    } else {
      return res.status(400).json({ error: "ログ管理操作が不正です。" });
    }

    store.writeCollections({ logs, logSettings });
    res.json({ status: "success", logs, logSettings, version: store.getVersion() });
  } catch (error) {
    console.error("ログ管理更新失敗:", error);
    res.status(500).json({ error: "ログ管理の更新に失敗しました" });
  }
});

/** 依頼履歴保持設定・履歴クリア */
app.patch("/api/admin/request-history", (req, res) => {
  try {
    const action = req.body?.action;
    const currentHistory = store.readCollection("requestHistory");
    const currentSettings = store.readCollection("historySettings");
    let requestHistory = currentHistory;
    let historySettings = currentSettings;

    if (action === "clear") {
      requestHistory = [];
    } else if (action === "setMaxSize") {
      const maxSize = Number(req.body?.maxSize);
      if (!maxSize) {
        return res.status(400).json({ error: "依頼履歴保持件数が不正です。" });
      }
      historySettings = { maxSize };
      requestHistory = currentHistory.slice(0, maxSize);
    } else {
      return res.status(400).json({ error: "依頼履歴管理操作が不正です。" });
    }

    const logs = appendLog(
      LOG_TYPES.SYSTEM,
      action === "clear"
        ? "停電作業の依頼履歴がすべてクリアされました。"
        : `最大依頼履歴数が ${historySettings.maxSize} 件に変更されました。`,
    );

    store.writeCollections({ requestHistory, historySettings, logs });
    res.json({
      status: "success",
      requestHistory,
      historySettings,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("依頼履歴管理更新失敗:", error);
    res.status(500).json({ error: "依頼履歴管理の更新に失敗しました" });
  }
});

// --- 電気室マップ ---
// mode: "svg" = 同梱の簡略図(public/maps)、"image" = 管理画面から追加した画像・PDFの地図
const ROOM_MAP_MODES = ["svg", "image"];
const ROOM_MAP_MAX_BYTES = 20 * 1024 * 1024;
const ROOM_MAP_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

const readRoomMapConfig = () => ({
  mode: ROOM_MAP_MODES.includes(store.readCollection("roomMapSettings")?.mode)
    ? store.readCollection("roomMapSettings").mode
    : "svg",
  maps: store.listRoomMaps(),
});

const cleanText = (value, max) => String(value ?? "").trim().slice(0, max);

// 変更後の地図一覧とログを返す共通処理
const sendRoomMapResult = (res, message) => {
  const logs = appendLog(LOG_TYPES.SYSTEM, message);
  const version = store.writeCollection("logs", logs);
  res.json({ status: "success", ...readRoomMapConfig(), logs, version });
};

app.get("/api/room-maps", (req, res) => {
  res.json(readRoomMapConfig());
});

app.get("/api/room-maps/:id/image", (req, res) => {
  const image = store.readRoomMapImage(req.params.id);
  if (!image) return res.status(404).end();
  // 画像の差し替えは新しい id で登録するため、同じ id の中身は変わらない
  res.set("Cache-Control", "private, max-age=86400").type(image.mime).send(Buffer.from(image.data));
});

app.put("/api/admin/room-map-settings", (req, res) => {
  const mode = req.body?.mode;
  if (!ROOM_MAP_MODES.includes(mode)) {
    return res.status(400).json({ error: "地図の種類が不正です。" });
  }
  store.writeCollection("roomMapSettings", { mode });
  sendRoomMapResult(
    res,
    `電気室マップの種類を「${mode === "svg" ? "簡略図" : "画像・PDF"}」に変更しました。`,
  );
});

app.post("/api/admin/room-maps", (req, res) => {
  const name = cleanText(req.body?.name, 100);
  const room = cleanText(req.body?.room, 100);
  const width = Number(req.body?.width);
  const height = Number(req.body?.height);
  const match = ROOM_MAP_DATA_URL.exec(String(req.body?.image ?? ""));
  if (!name || !match) {
    return res.status(400).json({ error: "地図の名前と画像(PNG/JPEG/WebP)が必要です。" });
  }
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 20000)) {
    return res.status(400).json({ error: "地図の画像サイズが不正です。" });
  }
  const data = Buffer.from(match[2], "base64");
  if (data.length > ROOM_MAP_MAX_BYTES) {
    return res.status(413).json({ error: "地図の画像が大きすぎます(20MBまで)。" });
  }
  try {
    store.createRoomMap({
      id: `MAP-${crypto.randomUUID()}`,
      name,
      room,
      width,
      height,
      mime: match[1],
      data,
    });
    sendRoomMapResult(res, `電気室マップ「${name}」を追加しました。`);
  } catch (error) {
    console.error("電気室マップ追加失敗:", error);
    res.status(500).json({ error: "電気室マップの追加に失敗しました" });
  }
});

app.patch("/api/admin/room-maps/:id", (req, res) => {
  const name = cleanText(req.body?.name, 100);
  if (!name) return res.status(400).json({ error: "地図の名前を入力してください。" });
  if (!store.updateRoomMap(req.params.id, { name, room: cleanText(req.body?.room, 100) })) {
    return res.status(404).json({ error: "地図が見つかりません。" });
  }
  sendRoomMapResult(res, `電気室マップ「${name}」を変更しました。`);
});

app.delete("/api/admin/room-maps/:id", (req, res) => {
  const map = store.listRoomMaps().find((m) => m.id === req.params.id);
  if (!map || !store.deleteRoomMap(map.id)) {
    return res.status(404).json({ error: "地図が見つかりません。" });
  }
  sendRoomMapResult(res, `電気室マップ「${map.name}」を削除しました。`);
});

/** キオスク画面スリープ設定の取得 */
app.get("/api/admin/kiosk-sleep", (req, res) => {
  try {
    const kioskSleepSettings = normalizeKioskSleepSettings(
      store.readCollection("kioskSleepSettings"),
    );
    res.json({
      status: "success",
      kioskSleepSettings,
      description: describeKioskSleepPolicy(kioskSleepSettings),
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("キオスクスリープ設定取得失敗:", error);
    res.status(500).json({ error: "キオスクスリープ設定の取得に失敗しました" });
  }
});

/** キオスク画面スリープ設定の更新 */
app.patch("/api/admin/kiosk-sleep", (req, res) => {
  try {
    const incoming = req.body?.kioskSleepSettings;
    if (!incoming || typeof incoming !== "object") {
      return res.status(400).json({ error: "キオスクスリープ設定が不正です。" });
    }

    const normalized = normalizeKioskSleepSettings(incoming);
    const kioskSleepSettings = {
      ...normalized,
      exceptions: pruneExpiredExceptions(normalized.exceptions),
      updatedAt: Date.now(),
    };

    const logs = appendLog(
      LOG_TYPES.SYSTEM,
      `キオスク画面スリープ設定が変更されました。(${describeKioskSleepPolicy(kioskSleepSettings)})`,
    );

    store.writeCollections({ kioskSleepSettings, logs });
    res.json({
      status: "success",
      kioskSleepSettings,
      description: describeKioskSleepPolicy(kioskSleepSettings),
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("キオスクスリープ設定更新失敗:", error);
    res.status(500).json({ error: "キオスクスリープ設定の更新に失敗しました" });
  }
});

/** キオスク端末が定期取得する、当日ぶんの実効スリープポリシー */
// 日付や例外期間の判定はサーバー側で解決し、kiosk 側スクリプトは key=value を読むだけにする。
app.get("/api/kiosk/sleep-policy", (req, res) => {
  try {
    const policy = resolveKioskSleepPolicy(store.readCollection("kioskSleepSettings"));
    res.type("text/plain; charset=utf-8");
    res.set("Cache-Control", "no-store");
    res.send(formatKioskSleepPolicyText(policy));
  } catch (error) {
    console.error("キオスクスリープポリシー配信失敗:", error);
    res.status(500).type("text/plain").send("error=policy-unavailable");
  }
});

/** 停電作業依頼の発行と子札予約 */
// プレビューは割当をシミュレーションするだけで、DBの札状態は変更しない。
app.post("/api/requests/preview", (req, res) => {
  try {
    const previewInput = readRequestInput(req.body?.request);
    if (!previewInput) {
      return res.status(400).json({ error: "依頼プレビューデータが不正です。" });
    }
    const previewRequest = { ...previewInput, id: String(req.body.request.id ?? "") };

    const { finalRequest, currentMccbList } = requestAssignmentService.buildRequestAssignment(previewRequest);

    res.json({
      status: "success",
      request: finalRequest,
      previewItems: requestAssignmentService.buildRequestPreviewItems(finalRequest, currentMccbList),
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼プレビュー作成失敗", error);
    res.status(500).json({ error: "停電作業依頼プレビューの作成に失敗しました" });
  }
});

// 本発行時に初めて子札を確保し、依頼と変更MCCBを永続化する。
app.post("/api/requests", (req, res) => {
  try {
    const requestInput = readRequestInput(req.body?.request);
    if (!requestInput) {
      return res.status(400).json({ error: "依頼データが不正です。" });
    }
    const missingField = findMissingRequestField(requestInput);
    if (missingField) return res.status(400).json({ error: missingField });
    const newRequest = {
      ...requestInput,
      id: resolveRequestId(req.body.request.id),
      timestamp: getTimestamp(),
    };
    const {
      currentRequests,
      beforeMccbList,
      currentMccbList,
      finalRequest,
    } = requestAssignmentService.buildRequestAssignment(newRequest);

    // 依頼本体と、実際に子札状態が変わった MCCB だけを保存して応答 payload を小さくする。
    const requests = [finalRequest, ...currentRequests];
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `👷 ${newRequest.workerName}氏の停電依頼を発行し\n子札を貸出予約しました。`,
    );
    const changedMccbs = preservePowerStateForRequestChanges(
      beforeMccbList,
      getChangedMccbs(beforeMccbList, currentMccbList),
    );

    // 子札の確保・解放と依頼一覧は同時にコミットし、依頼のない貸出札を残さない。
    store.transaction(() => {
      store.writeMccbs(changedMccbs);
      store.writeCollections({ requests, logs });
    });

    res.json({
      status: "success",
      request: finalRequest,
      // ブラウザ印刷が発行結果そのものを刷れるよう、確定した割当の表示項目も返す。
      previewItems: requestAssignmentService.buildRequestPreviewItems(finalRequest, currentMccbList),
      requests,
      logs,
      changedMccbs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼発行失敗:", error);
    res.status(500).json({ error: "停電作業依頼の発行に失敗しました" });
  }
});

/** 停電作業依頼の仮発行（子札は確保しない） */
// 仮発行は入力内容のみ保存し、issue時点の最新空き状況で割当をやり直す。
app.post("/api/draft-requests", (req, res) => {
  try {
    const draftRequest = readRequestInput(req.body?.request);
    if (!draftRequest) {
      return res.status(400).json({ error: "仮発行依頼データが不正です。" });
    }

    const currentDrafts = store.readCollection("draftRequests") || [];
    const finalDraft = {
      ...draftRequest,
      id: `DRAFT-${Date.now()}`,
      timestamp: getTimestamp(),
      // 仮発行は設備選定だけを保存し、本発行時点の空き札で再計算する。
      reservedCards: undefined,
    };
    const draftRequests = [finalDraft, ...currentDrafts];
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `👷 ${finalDraft.workerName || "作業者"}氏の停電依頼を仮発行しました。`,
    );

    store.writeCollections({ draftRequests, logs });

    res.json({
      status: "success",
      draftRequest: finalDraft,
      draftRequests,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼仮発行失敗:", error);
    res.status(500).json({ error: "停電作業依頼の仮発行に失敗しました" });
  }
});

/** 仮発行依頼を本発行し、現在の空き子札で割当する */
app.post("/api/draft-requests/:id/issue", (req, res) => {
  try {
    const currentDrafts = store.readCollection("draftRequests") || [];
    const draftToIssue = currentDrafts.find((request) => request.id === req.params.id);

    if (!draftToIssue) {
      return res.status(404).json({ error: "対象の仮発行依頼が見つかりません。" });
    }

    const missingField = findMissingRequestField(draftToIssue);
    if (missingField) {
      return res.status(400).json({ error: `${missingField}仮発行依頼を編集してから発行してください。` });
    }

    const newRequest = createIssueRequestFromDraft(draftToIssue);
    const {
      currentRequests,
      beforeMccbList,
      currentMccbList,
      finalRequest,
    } = requestAssignmentService.buildRequestAssignment(newRequest);

    const requests = [finalRequest, ...currentRequests];
    const draftRequests = currentDrafts.filter((request) => request.id !== req.params.id);
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `👷 ${newRequest.workerName || "作業者"}氏の仮発行依頼を本発行し\n子札を貸出予約しました。`,
    );
    const changedMccbs = preservePowerStateForRequestChanges(
      beforeMccbList,
      getChangedMccbs(beforeMccbList, currentMccbList),
    );

    store.transaction(() => {
      store.writeMccbs(changedMccbs);
      store.writeCollections({ requests, draftRequests, logs });
    });

    res.json({
      status: "success",
      request: finalRequest,
      requests,
      draftRequests,
      logs,
      changedMccbs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("仮発行依頼の本発行失敗:", error);
    res.status(500).json({ error: "仮発行依頼の本発行に失敗しました" });
  }
});

/** 仮発行依頼の編集（作業者・作業内容・停電対象設備） */
app.patch("/api/draft-requests/:id", (req, res) => {
  try {
    const currentDrafts = store.readCollection("draftRequests") || [];
    const draftIndex = currentDrafts.findIndex((request) => request.id === req.params.id);

    if (draftIndex === -1) {
      return res.status(404).json({ error: "対象の仮発行依頼が見つかりません。" });
    }

    const draftInput = readRequestInput(req.body);
    if (!draftInput) {
      return res.status(400).json({ error: "仮発行依頼データが不正です。" });
    }
    if (draftInput.targetMccbIds.length === 0) {
      return res.status(400).json({ error: "停電対象設備を1件以上選択してください。" });
    }
    const updatedDraft = { ...currentDrafts[draftIndex], ...draftInput };

    const draftRequests = [...currentDrafts];
    draftRequests[draftIndex] = updatedDraft;
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `📝 ${updatedDraft.workerName || "作業者"}氏の仮発行依頼を編集しました。`,
    );

    store.writeCollections({ draftRequests, logs });

    res.json({
      status: "success",
      draftRequest: updatedDraft,
      draftRequests,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("仮発行依頼編集失敗:", error);
    res.status(500).json({ error: "仮発行依頼の編集に失敗しました" });
  }
});

/** 仮発行依頼の削除 */
app.delete("/api/draft-requests/:id", (req, res) => {
  try {
    const currentDrafts = store.readCollection("draftRequests") || [];
    const draftToDelete = currentDrafts.find((request) => request.id === req.params.id);

    if (!draftToDelete) {
      return res.status(404).json({ error: "対象の仮発行依頼が見つかりません。" });
    }
    const draftRequests = currentDrafts.filter((request) => request.id !== req.params.id);
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `👷 ${draftToDelete.workerName || "作業者"}氏の仮発行依頼を削除しました。`,
    );

    store.writeCollections({ draftRequests, logs });

    res.json({
      status: "success",
      draftRequests,
      logs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("仮発行依頼削除失敗:", error);
    res.status(500).json({ error: "仮発行依頼の削除に失敗しました" });
  }
});

/** 発行中依頼の編集（作業者・作業内容） */
// 対象設備の増減は札の確保と解放を伴うため、設備追加と一部返却のAPIに任せる。
app.patch("/api/requests/:id", (req, res) => {
  try {
    const currentRequests = store.readCollection("requests") || [];
    const targetRequest = currentRequests.find(
      (request) => request.id === req.params.id,
    );

    if (!targetRequest) {
      return res.status(404).json({ error: "対象の依頼が見つかりません。" });
    }

    const missingField = findMissingRequestField(req.body || {});
    if (missingField) return res.status(400).json({ error: missingField });
    const { workerName, workContent } = req.body;
    if (!isShortString(workerName) || !isShortString(workContent)) {
      return res.status(400).json({ error: "作業者名・作業内容が長すぎます。" });
    }

    const affectedMccbIds = Object.values(targetRequest.reservedCards || {})
      .map((resInfo) => resInfo?.actualMccbId)
      .filter(Boolean);
    const beforeMccbList = store.readMccbsByIds(affectedMccbIds);
    const currentMccbList = renameReservedCardWorker(
      beforeMccbList,
      targetRequest.reservedCards,
      targetRequest.workerName,
      workerName,
    );

    const updatedRequest = {
      ...targetRequest,
      workerName,
      workContent:
        typeof workContent === "string" ? workContent : targetRequest.workContent,
    };
    const requests = currentRequests.map((request) =>
      request.id === targetRequest.id ? updatedRequest : request,
    );
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `📝 ${workerName}氏の停電依頼を編集しました。`,
    );
    const changedMccbs = preservePowerStateForRequestChanges(
      beforeMccbList,
      getChangedMccbs(beforeMccbList, currentMccbList),
    );

    // 子札の確保・解放と依頼一覧は同時にコミットし、依頼のない貸出札を残さない。
    store.transaction(() => {
      store.writeMccbs(changedMccbs);
      store.writeCollections({ requests, logs });
    });

    res.json({
      status: "success",
      request: updatedRequest,
      requests,
      logs,
      changedMccbs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼編集失敗:", error);
    res.status(500).json({ error: "停電作業依頼の編集に失敗しました" });
  }
});

/** 発行済み停電作業依頼への対象設備追加 */
// 発行済み依頼への設備追加は、既存割当を維持したまま追加分だけ確保する。
app.patch("/api/requests/:id/targets", (req, res) => {
  try {
    const targetMccbIds = Array.isArray(req.body?.targetMccbIds)
      ? req.body.targetMccbIds
      : null;
    const dummyNames =
      req.body?.dummyNames && typeof req.body.dummyNames === "object"
        ? req.body.dummyNames
        : {};

    if (!targetMccbIds) {
      return res.status(400).json({ error: "追加する設備データが不正です。" });
    }

    const currentRequests = store.readCollection("requests") || [];
    const targetRequest = currentRequests.find(
      (request) => request.id === req.params.id,
    );

    if (!targetRequest) {
      return res.status(404).json({ error: "対象の依頼が見つかりません。" });
    }

    const addition = requestAssignmentService.buildRequestTargetAddition(
      targetRequest,
      targetMccbIds,
      dummyNames,
    );

    if (!addition) {
      return res.status(400).json({ error: "追加可能な設備が選択されていません。" });
    }
    const requests = currentRequests.map((request) =>
      request.id === targetRequest.id ? addition.updatedRequest : request,
    );
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `👷 ${targetRequest.workerName || "作業者"}氏の停電依頼に ${addition.additionalTargetIds.length} 件の設備を追加し\n子札を貸出予約しました。`,
    );
    const changedMccbs = preservePowerStateForRequestChanges(
      addition.beforeMccbList,
      getChangedMccbs(addition.beforeMccbList, addition.currentMccbList),
    );

    // 子札の確保・解放と依頼一覧は同時にコミットし、依頼のない貸出札を残さない。
    store.transaction(() => {
      store.writeMccbs(changedMccbs);
      store.writeCollections({ requests, logs });
    });

    res.json({
      status: "success",
      request: addition.updatedRequest,
      requests,
      logs,
      changedMccbs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼への設備追加失敗:", error);
    res.status(500).json({ error: "停電作業依頼への設備追加に失敗しました" });
  }
});

/** 発行中依頼の対象設備を一部返却（子札を解放し依頼には返却済みとして残す） */
// 一時返却と違い予約自体を解除するため、解放した札は他作業者が使えるようになる。
app.patch("/api/requests/:id/targets/return", (req, res) => {
  try {
    const requestedTargetIds = Array.isArray(req.body?.targetMccbIds)
      ? [...new Set(req.body.targetMccbIds.filter(Boolean))]
      : null;

    if (!requestedTargetIds || requestedTargetIds.length === 0) {
      return res.status(400).json({ error: "返却する設備が選択されていません。" });
    }

    const currentRequests = store.readCollection("requests") || [];
    const targetRequest = currentRequests.find(
      (request) => request.id === req.params.id,
    );

    if (!targetRequest) {
      return res.status(404).json({ error: "対象の依頼が見つかりません。" });
    }

    const currentTargetIds = new Set(targetRequest.targetMccbIds || []);
    const returnedCardsBefore = targetRequest.returnedCards || {};
    // 依頼に含まれない設備と、既に返却済みの設備は二重返却にならないよう除外する。
    const returnTargetIds = requestedTargetIds.filter(
      (targetId) => currentTargetIds.has(targetId) && !returnedCardsBefore[targetId],
    );

    if (returnTargetIds.length === 0) {
      return res.status(400).json({ error: "返却できる設備が選択されていません。" });
    }

    const returnTargetIdSet = new Set(returnTargetIds);
    const remainingTargetCount = (targetRequest.targetMccbIds || []).filter(
      (targetId) =>
        !returnedCardsBefore[targetId] && !returnTargetIdSet.has(targetId),
    ).length;

    // 全設備の返却は依頼自体の終了なので、履歴が残る解約・作業完了へ誘導する。
    if (remainingTargetCount === 0) {
      return res.status(400).json({
        error: "すべての設備は一部返却できません。解約・作業完了を実行してください。",
      });
    }

    const affectedMccbIds = returnTargetIds
      .map((targetId) => targetRequest.reservedCards?.[targetId]?.actualMccbId)
      .filter(Boolean);
    const beforeMccbList = store.readMccbsByIds(affectedMccbIds);
    let currentMccbList = cloneMccbListForMutation(beforeMccbList);

    returnTargetIds.forEach((targetId) => {
      currentMccbList = releaseReservedCard(
        currentMccbList,
        targetRequest.reservedCards?.[targetId],
        targetRequest.workerName,
      );
    });

    const returnedTimestamp = getTimestamp();
    const reservedCards = { ...(targetRequest.reservedCards || {}) };
    const returnedCards = { ...returnedCardsBefore };
    returnTargetIds.forEach((targetId) => {
      // 予約から外して札を解放しつつ、いつ何を返したかは依頼と履歴に残す。
      returnedCards[targetId] = {
        ...(reservedCards[targetId] || {}),
        returnedTimestamp,
      };
      delete reservedCards[targetId];
    });

    const updatedRequest = { ...targetRequest, reservedCards, returnedCards };
    const requests = currentRequests.map((request) =>
      request.id === targetRequest.id ? updatedRequest : request,
    );
    const returnedMccbNames = store
      .readMccbsByIds(returnTargetIds)
      .map((mccb) => mccb.name)
      .filter(Boolean);
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `👷 ${targetRequest.workerName || "作業者"}氏の停電依頼から ${returnTargetIds.length} 件の設備を返却し\n子札を解放しました。\n対象: ${returnedMccbNames.join("、") || "名称不明"}`,
    );
    const changedMccbs = preservePowerStateForRequestChanges(
      beforeMccbList,
      getChangedMccbs(beforeMccbList, currentMccbList),
    );

    // 子札の確保・解放と依頼一覧は同時にコミットし、依頼のない貸出札を残さない。
    store.transaction(() => {
      store.writeMccbs(changedMccbs);
      store.writeCollections({ requests, logs });
    });

    res.json({
      status: "success",
      request: updatedRequest,
      requests,
      logs,
      changedMccbs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼の設備一部返却失敗:", error);
    res.status(500).json({ error: "停電作業依頼の設備一部返却に失敗しました" });
  }
});

/** 発行中依頼の対象設備ごとの子札を一時返却・再貸出 */
app.patch("/api/requests/:id/targets/:targetId/card", (req, res) => {
  try {
    const action = req.body?.action;
    if (!["return", "borrow"].includes(action)) {
      return res.status(400).json({ error: "子札操作が不正です。" });
    }

    const currentRequests = store.readCollection("requests") || [];
    const targetRequest = currentRequests.find((request) => request.id === req.params.id);
    if (!targetRequest) {
      return res.status(404).json({ error: "対象の依頼が見つかりません。" });
    }

    const reserveInfo = targetRequest.reservedCards?.[req.params.targetId];
    if (!reserveInfo?.actualMccbId || !reserveInfo?.cardNo) {
      return res.status(400).json({ error: "操作できる確保札がありません。" });
    }

    const beforeMccbList = store.readMccbsByIds([reserveInfo.actualMccbId]);
    let currentMccbList = cloneMccbListForMutation(beforeMccbList);
    let operated = false;
    let blockedByOtherWorker = false;

    // 一時返却/再貸出は予約済みの 1 枚だけを操作し、他作業者の札は触らない。
    currentMccbList = currentMccbList.map((mccb) => {
      if (mccb.id !== reserveInfo.actualMccbId || !Array.isArray(mccb.childCards)) {
        return mccb;
      }

      const cardIdx = mccb.childCards.findIndex((card) => card.id === reserveInfo.cardNo);
      if (cardIdx === -1) return mccb;

      const card = mccb.childCards[cardIdx];
      const updatedCards = [...mccb.childCards];
      if (action === "return") {
        if (!card.isBorrowed) return mccb;
        if (card.workerName && card.workerName !== targetRequest.workerName) {
          blockedByOtherWorker = true;
          return mccb;
        }
        updatedCards[cardIdx] = { ...card, isBorrowed: false, workerName: "" };
      } else {
        if (card.isBorrowed) {
          if (card.workerName !== targetRequest.workerName) blockedByOtherWorker = true;
          return mccb;
        }
        updatedCards[cardIdx] = {
          ...card,
          isBorrowed: true,
          workerName: targetRequest.workerName || "",
        };
      }
      operated = true;
      return { ...mccb, childCards: updatedCards };
    });

    if (blockedByOtherWorker) {
      return res.status(409).json({ error: "別作業者が使用中の子札は操作できません。" });
    }
    const changedMccbs = preservePowerStateForRequestChanges(
      beforeMccbList,
      getChangedMccbs(beforeMccbList, currentMccbList),
    );
    const logs = operated
      ? appendLog(
          LOG_TYPES.CARD_LOAN,
          `👷 ${targetRequest.workerName || "作業者"}氏の停電依頼で ${reserveInfo.displayName} No.${reserveInfo.cardNo} を${action === "return" ? "一時返却" : "再貸出"}しました。`,
        )
      : store.readCollection("logs");

    store.transaction(() => {
      store.writeMccbs(changedMccbs);
      if (operated) store.writeCollection("logs", logs);
    });

    res.json({
      status: "success",
      requests: currentRequests,
      logs,
      changedMccbs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼の子札操作失敗:", error);
    res.status(500).json({ error: "停電作業依頼の子札操作に失敗しました" });
  }
});

/** 停電作業依頼の完了・解約と子札返却 */
// 依頼完了時は予約札を返却し、完了内容を履歴へ移して進行中一覧から除く。
app.delete("/api/requests/:id", (req, res) => {
  try {
    const currentRequests = store.readCollection("requests") || [];
    const currentHistory = store.readCollection("requestHistory") || [];
    const historySettings = store.readCollection("historySettings");
    const reqToDelete = currentRequests.find((request) => request.id === req.params.id);

    if (!reqToDelete) {
      return res.status(404).json({ error: "対象の依頼が見つかりません。" });
    }

    const affectedMccbIds = Object.values(reqToDelete.reservedCards || {})
      .map((resInfo) => resInfo?.actualMccbId)
      .filter(Boolean);
    const beforeMccbList = store.readMccbsByIds(affectedMccbIds);
    let currentMccbList = cloneMccbListForMutation(beforeMccbList);

    // 完了時は依頼者本人が確保している札だけを返却し、別作業者の貸出状態を守る。
    Object.values(reqToDelete.reservedCards || {}).forEach((resInfo) => {
      currentMccbList = releaseReservedCard(
        currentMccbList,
        resInfo,
        reqToDelete.workerName,
      );
    });

    const completedRequest = {
      ...reqToDelete,
      completedTimestamp: getTimestamp(),
    };
    const requests = currentRequests.filter((request) => request.id !== req.params.id);
    const maxHistorySize = historySettings?.maxSize || DEFAULT_MAX_SIZE;
    const requestHistory = [completedRequest, ...currentHistory].slice(0, maxHistorySize);
    const logs = appendLog(
      LOG_TYPES.OPERATION,
      `👷 ${reqToDelete.workerName || "作業者"}氏の作業完了に伴い\n子札が返却されました。`,
    );
    const changedMccbs = preservePowerStateForRequestChanges(
      beforeMccbList,
      getChangedMccbs(beforeMccbList, currentMccbList),
    );

    store.transaction(() => {
      store.writeMccbs(changedMccbs);
      store.writeCollections({ requests, requestHistory, logs });
    });

    res.json({
      status: "success",
      requests,
      requestHistory,
      logs,
      changedMccbs,
      version: store.getVersion(),
    });
  } catch (error) {
    console.error("停電作業依頼完了失敗:", error);
    res.status(500).json({ error: "停電作業依頼の完了処理に失敗しました" });
  }
});

// ==========================================
// 3. 静的ファイル配信・SPAキャッチオールルーティング
// ==========================================

// ビルドされた React アプリ (Vite等) の dist ディレクトリを静的ファイルとして配信
app.use(express.static(path.join(__dirname, "dist")));

// Express v5 仕様: API以外のURLリクエストをすべてフロントエンドの index.html へ流す (SPA用)
app.get("/{*splat}", (req, res) => {
  res.sendFile(path.join(__dirname, "dist", "index.html"));
});

// ==========================================
// 4. サーバーの起動
// ==========================================
httpServer = app.listen(PORT, HOST, () => {
  const localIp = getLocalIpAddress();
  console.log("==================================================");
  console.log(" 🚀 禁止札データ(SQLite) & Webサーバーが一体型で正常稼働しました");
  console.log(` 🌐 待受: http://${HOST}:${PORT}`);
  console.log(` 🌐 LAN接続URL目安: http://${localIp}:${PORT}`);
  console.log(` 💾 DB: ${DB_PATH}`);
  console.log("==================================================");
});

httpServer.on("error", (error) => {
  console.error("Webサーバー起動失敗:", error);
  process.exit(1);
});
