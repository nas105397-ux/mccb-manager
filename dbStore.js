import fs from "fs";
import { DatabaseSync } from "node:sqlite";

// SQLite 永続化層。MCCB/子札は正規化テーブル、その他の画面設定や履歴は JSON collection として保存する。
const COLLECTION_KEYS = [
  "rooms",
  "categories",
  "categoryColors",
  "logs",
  "logSettings",
  "requests",
  "draftRequests",
  "deviceGroups",
  "workerNames",
  "requestHistory",
  "historySettings",
  "kioskSleepSettings",
  "roomMapSettings",
];

const CORE_COLLECTION_KEYS = [
  "rooms",
  "categories",
  "categoryColors",
  "logSettings",
  "requests",
  "draftRequests",
  "deviceGroups",
  "workerNames",
  "historySettings",
];

const UPSERT_COLLECTION_SQL = `
  INSERT INTO app_collections (key, value_json)
  VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
`;

const boolToInt = (value) => (value ? 1 : 0);
const intToBool = (value) => value === 1;

const parseJson = (value, fallback) => {
  if (value == null || value === "") return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const normalizeData = (data, defaults) => {
  // 旧版の「MCCB配列だけ」の保存形式も受け入れ、現行のオブジェクト形式へ揃える。
  const source = data && typeof data === "object" ? data : {};
  const isArrayPayload = Array.isArray(data);

  return {
    mccbList: source.mccbList || (isArrayPayload ? data : defaults.mccbList),
    rooms: source.rooms || defaults.rooms,
    categories: source.categories || defaults.categories,
    categoryColors: source.categoryColors || defaults.categoryColors,
    logs: source.logs || defaults.logs,
    logSettings: source.logSettings || defaults.logSettings,
    requests: source.requests || defaults.requests,
    draftRequests: source.draftRequests || defaults.draftRequests,
    deviceGroups: source.deviceGroups || defaults.deviceGroups,
    workerNames: source.workerNames || defaults.workerNames,
    requestHistory: source.requestHistory || defaults.requestHistory,
    historySettings: source.historySettings || defaults.historySettings,
    kioskSleepSettings: source.kioskSleepSettings || defaults.kioskSleepSettings,
    roomMapSettings: source.roomMapSettings || defaults.roomMapSettings,
  };
};

const toMccbObject = (row, childCards = []) => ({
  ...parseJson(row.extra_json, {}),
  id: row.id,
  room: row.room,
  category: row.category,
  name: row.name,
  isPowerOff: intToBool(row.is_power_off),
  isFavorite: intToBool(row.is_favorite),
  ...(row.is_dummy ? { isDummy: true } : {}),
  childCards,
});

const createBackupFileName = () => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return [
    "mccb_data",
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`,
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
  ].join("_") + ".sqlite";
};

export const BACKUP_FILE_PATTERN = /^mccb_data_\d{8}_\d{6}\.sqlite$/;

// バックアップフォルダ内の DB バックアップを新しい順に返す。
export function listBackupFiles(backupDir) {
  if (!fs.existsSync(backupDir)) return [];

  return fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && BACKUP_FILE_PATTERN.test(entry.name))
    .map((entry) => {
      const stat = fs.statSync(`${backupDir}/${entry.name}`);
      return { fileName: entry.name, size: stat.size, createdAt: stat.mtimeMs };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

// 一番新しいバックアップから間隔が空いたか。時計が戻って未来の日付に見えるときも作っておく。
export const isBackupDue = (backups, intervalMs, now = Date.now()) => {
  const age = now - (backups[0]?.createdAt ?? 0);
  return backups.length === 0 || age < 0 || age >= intervalMs;
};

export function createMccbStore({ dbPath, defaults, seedDefaults = true }) {
  // DB接続とスキーマ初期化をここで完結させ、API層には操作関数だけを公開する。
  const db = new DatabaseSync(dbPath);
  let lastCheckpointAt = 0;

  db.exec(`
    PRAGMA journal_mode = WAL;
    -- NORMAL だと停電で直前の貸出記録が失われることがあるため、保存のたびにディスクへ書き切る。
    PRAGMA synchronous = FULL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS mccbs (
      id TEXT PRIMARY KEY,
      room TEXT NOT NULL,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      is_power_off INTEGER NOT NULL DEFAULT 0,
      is_favorite INTEGER NOT NULL DEFAULT 0,
      is_dummy INTEGER NOT NULL DEFAULT 0,
      extra_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS child_cards (
      mccb_id TEXT NOT NULL,
      card_id INTEGER NOT NULL,
      is_borrowed INTEGER NOT NULL DEFAULT 0,
      worker_name TEXT NOT NULL DEFAULT '',
      extra_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY (mccb_id, card_id),
      FOREIGN KEY (mccb_id) REFERENCES mccbs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS app_collections (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- 管理画面から追加した電気室マップ(画像)。DB に入れてバックアップ・復旧の対象にする。
    CREATE TABLE IF NOT EXISTS room_maps (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      room TEXT NOT NULL DEFAULT '',
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      mime TEXT NOT NULL,
      data BLOB NOT NULL
    );
  `);

  // 設備を全部消した DB を初回起動と取り違えて既定値で上書きしないよう、設定側の行も見る。
  const hasRows = () =>
    !!db.prepare("SELECT 1 FROM mccbs UNION ALL SELECT 1 FROM app_collections LIMIT 1").get();

  const getVersion = () => {
    const row = db
      .prepare("SELECT value FROM app_meta WHERE key = ?")
      .get("data_version");
    return Number(row?.value || 0);
  };

  const setVersion = (version) => {
    db.prepare(
      `INSERT INTO app_meta (key, value)
       VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run("data_version", String(version));
  };

  const bumpVersion = () => {
    // 同一ミリ秒内の連続更新でも必ず単調増加させ、他端末が変更を検出できるようにする。
    const nextVersion = Math.max(Date.now(), getVersion() + 1);
    setVersion(nextVersion);
    return nextVersion;
  };

  // 書き込み系処理は必ず即時トランザクションに乗せ、途中失敗時はDB状態を戻す。
  // 外側のトランザクション内で呼ばれた場合は、外側の1回のコミットにまとめる。
  let transactionDepth = 0;
  const runImmediateTransaction = (operation) => {
    if (transactionDepth > 0) return operation();

    db.exec("BEGIN IMMEDIATE");
    transactionDepth += 1;
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    } finally {
      transactionDepth -= 1;
    }
  };

  // WAL 運用中のファイル肥大対策。バックアップ/終了時は TRUNCATE で確実に反映する。
  const checkpointWal = ({ force = false, mode = "PASSIVE" } = {}) => {
    const now = Date.now();
    if (!force && now - lastCheckpointAt < 60_000) return null;

    const checkpointMode = mode === "TRUNCATE" ? "TRUNCATE" : "PASSIVE";
    try {
      const result = db
        .prepare(`PRAGMA wal_checkpoint(${checkpointMode})`)
        .all();
      lastCheckpointAt = now;
      return result?.[0] || null;
    } catch (error) {
      console.warn("SQLite WAL checkpoint skipped:", error.message);
      return null;
    }
  };

  const close = () => {
    checkpointWal({ force: true, mode: "TRUNCATE" });
    db.close();
  };

  const createBackup = ({ backupDir, maxFiles = 10 } = {}) => {
    if (!backupDir) {
      throw new Error("backupDir is required");
    }

    // コピー前に WAL を本体へ取り込み、単体の .sqlite だけで復旧できるバックアップにする。
    checkpointWal({ force: true, mode: "TRUNCATE" });
    fs.mkdirSync(backupDir, { recursive: true });

    const fileName = createBackupFileName();
    const backupPath = `${backupDir}/${fileName}`;
    fs.copyFileSync(dbPath, backupPath);

    for (const oldFile of listBackupFiles(backupDir).slice(Math.max(1, maxFiles))) {
      fs.unlinkSync(`${backupDir}/${oldFile.fileName}`);
    }

    return {
      fileName,
      path: backupPath,
      size: fs.statSync(backupPath).size,
    };
  };

  const readCollection = (key) => {
    const row = db
      .prepare("SELECT value_json FROM app_collections WHERE key = ?")
      .get(key);
    return parseJson(row?.value_json, defaults[key]);
  };

  const readCollectionPage = (key, page = 1, pageSize = 50) => {
    // 範囲外のページ指定を補正し、空配列でも1ページ目として返す。
    const items = readCollection(key);
    const normalizedItems = Array.isArray(items) ? items : [];
    const safePageSize = Math.max(1, Number(pageSize) || 50);
    const total = normalizedItems.length;
    const totalPages = Math.max(1, Math.ceil(total / safePageSize));
    const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const start = (safePage - 1) * safePageSize;

    return {
      items: normalizedItems.slice(start, start + safePageSize),
      page: safePage,
      pageSize: safePageSize,
      total,
      totalPages,
      version: getVersion(),
    };
  };

  const writeCollection = (key, value) => {
    db.prepare(UPSERT_COLLECTION_SQL).run(key, JSON.stringify(value));
    return bumpVersion();
  };

  const writeCollections = (entries) => {
    // 関連する複数設定は一括コミットし、途中状態を他の読み取りへ見せない。
    const upsert = db.prepare(UPSERT_COLLECTION_SQL);

    runImmediateTransaction(() => {
      for (const [key, value] of Object.entries(entries)) {
        upsert.run(key, JSON.stringify(value));
      }
    });

    return bumpVersion();
  };

  const readMccb = (id) => {
    const row = db
      .prepare(
        `SELECT id, room, category, name, is_power_off, is_favorite, is_dummy, extra_json
         FROM mccbs
         WHERE id = ?`,
      )
      .get(id);

    if (!row) return null;

    const childCards = db
      .prepare(
        `SELECT card_id, is_borrowed, worker_name, extra_json
         FROM child_cards
         WHERE mccb_id = ?
         ORDER BY card_id`,
      )
      .all(id)
      .map((card) => ({
        ...parseJson(card.extra_json, {}),
        id: card.card_id,
        isBorrowed: intToBool(card.is_borrowed),
        workerName: card.worker_name,
      }));

    return toMccbObject(row, childCards);
  };

  const readMccbsByIds = (ids) => {
    // 重複IDを除去しつつ、呼び出し側が指定した順序で結果を返す。
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    return uniqueIds.map((id) => readMccb(id)).filter(Boolean);
  };

  const readDummyMccbs = () => {
    const rows = db
      .prepare(
        `SELECT id
         FROM mccbs
         WHERE is_dummy = 1 OR name LIKE '%ダミー%' OR id LIKE '%DUMMY%'
         ORDER BY rowid`,
      )
      .all();
    return rows.map((row) => readMccb(row.id)).filter(Boolean);
  };

  const writeMccb = (mccb, now = Date.now()) => {
    // 定義済み列以外はextra_jsonへ退避し、項目追加時の後方互換性を保つ。
    const {
      id,
      room,
      category,
      name,
      isPowerOff,
      isFavorite,
      isDummy,
      childCards,
      ...extra
    } = mccb;

    db.prepare(
      `INSERT INTO mccbs (
        id, room, category, name, is_power_off, is_favorite, is_dummy, extra_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        room = excluded.room,
        category = excluded.category,
        name = excluded.name,
        is_power_off = excluded.is_power_off,
        is_favorite = excluded.is_favorite,
        is_dummy = excluded.is_dummy,
        extra_json = excluded.extra_json,
        updated_at = excluded.updated_at`,
    ).run(
      id,
      room || "",
      category || "",
      name || "",
      boolToInt(isPowerOff),
      boolToInt(isFavorite),
      boolToInt(isDummy),
      JSON.stringify(extra),
      now,
    );

    // 子札は差分更新せず全置換し、削除された札がDBに残ることを防ぐ。
    db.prepare("DELETE FROM child_cards WHERE mccb_id = ?").run(id);

    const insertChildCard = db.prepare(`
      INSERT INTO child_cards (
        mccb_id, card_id, is_borrowed, worker_name, extra_json
      ) VALUES (?, ?, ?, ?, ?)
    `);

    const cards = Array.isArray(childCards) ? childCards : [];
    for (const card of cards) {
      const { id: cardId, isBorrowed, workerName, ...cardExtra } = card;
      insertChildCard.run(
        id,
        Number(cardId),
        boolToInt(isBorrowed),
        workerName || "",
        JSON.stringify(cardExtra),
      );
    }
  };

  const saveAll = (data) => {
    const normalized = normalizeData(data, defaults);
    const now = Date.now();

    // CSV 取込やバックアップ復旧は全体置換なので、MCCB と collection を同一 transaction で入れ替える。
    runImmediateTransaction(() => {
      db.exec("DELETE FROM child_cards");
      db.exec("DELETE FROM mccbs");

      const upsertCollection = db.prepare(UPSERT_COLLECTION_SQL);

      for (const mccb of normalized.mccbList) {
        writeMccb(mccb, now);
      }

      for (const key of COLLECTION_KEYS) {
        upsertCollection.run(key, JSON.stringify(normalized[key]));
      }

      // 地図は復旧のときだけ渡される。CSV 取込などでは今の地図を残す。
      if (data.roomMaps) {
        db.exec("DELETE FROM room_maps");
        data.roomMaps.forEach(createRoomMap);
      }
    });

    return { ...normalized, version: bumpVersion() };
  };

  const readMccbList = () => {
    const rows = db
      .prepare(
        `SELECT id, room, category, name, is_power_off, is_favorite, is_dummy, extra_json
         FROM mccbs
         ORDER BY rowid`,
      )
      .all();

    const childRows = db
      .prepare(
        `SELECT mccb_id, card_id, is_borrowed, worker_name, extra_json
         FROM child_cards
         ORDER BY mccb_id, card_id`,
      )
      .all();

    // 子札を一括取得して親IDごとに束ね、MCCBごとのN+1問い合わせを避ける。
    const childCardsByMccb = new Map();
    for (const row of childRows) {
      const cards = childCardsByMccb.get(row.mccb_id) || [];
      cards.push({
        ...parseJson(row.extra_json, {}),
        id: row.card_id,
        isBorrowed: intToBool(row.is_borrowed),
        workerName: row.worker_name,
      });
      childCardsByMccb.set(row.mccb_id, cards);
    }

    return rows.map((row) =>
      toMccbObject(row, childCardsByMccb.get(row.id) || []),
    );
  };

  const readCollections = (keys) => {
    if (!keys.length) return {};

    const collections = new Map(
      db
        .prepare(
          `SELECT key, value_json
           FROM app_collections
           WHERE key IN (${keys.map(() => "?").join(",")})`,
        )
        .all(...keys)
        .map((row) => [row.key, row.value_json]),
    );

    return Object.fromEntries(
      keys.map((key) => [key, parseJson(collections.get(key), defaults[key])]),
    );
  };

  const readAll = () => {
    const data = {
      mccbList: readMccbList(),
      ...readCollections(COLLECTION_KEYS),
    };

    return { ...normalizeData(data, defaults), version: getVersion() };
  };

  const readCoreData = () => {
    // 常時ポーリングでは大きくなりやすいログ/履歴を省き、画面状態だけを同期する。
    const data = {
      mccbList: readMccbList(),
      ...readCollections(CORE_COLLECTION_KEYS),
      logs: [],
      requestHistory: [],
    };

    return { ...normalizeData(data, defaults), version: getVersion(), core: true };
  };

  const updateMccb = (updatedMccb) => {
    const before = readMccb(updatedMccb.id);
    if (!before) return null;

    runImmediateTransaction(() => {
      writeMccb(updatedMccb);
    });

    const version = bumpVersion();

    return {
      before,
      after: readMccb(updatedMccb.id),
      version,
    };
  };

  const createMccb = (mccb) => {
    runImmediateTransaction(() => {
      writeMccb(mccb);
    });

    return {
      mccb: readMccb(mccb.id),
      version: bumpVersion(),
    };
  };

  const deleteMccb = (id) => {
    const existing = readMccb(id);
    if (!existing) return null;

    runImmediateTransaction(() => {
      db.prepare("DELETE FROM child_cards WHERE mccb_id = ?").run(id);
      db.prepare("DELETE FROM mccbs WHERE id = ?").run(id);
    });

    return {
      deleted: existing,
      version: bumpVersion(),
    };
  };

  const writeMccbs = (mccbs) => {
    const now = Date.now();

    // 依頼発行などの部分更新用。変更がない場合は version を進めない。
    runImmediateTransaction(() => {
      for (const mccb of mccbs) {
        writeMccb(mccb, now);
      }
    });

    return mccbs.length > 0 ? bumpVersion() : getVersion();
  };

  const listRoomMaps = () =>
    db.prepare("SELECT id, name, room, width, height FROM room_maps ORDER BY rowid").all();

  // 復旧用に画像も含めて全件返す。
  const readRoomMaps = () => db.prepare("SELECT * FROM room_maps ORDER BY rowid").all();

  const readRoomMapImage = (id) =>
    db.prepare("SELECT mime, data FROM room_maps WHERE id = ?").get(id);

  const createRoomMap = ({ id, name, room, width, height, mime, data }) => {
    db.prepare(
      "INSERT INTO room_maps (id, name, room, width, height, mime, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(id, name, room, width, height, mime, data);
    return bumpVersion();
  };

  // 変更・削除した行があれば true
  const updateRoomMap = (id, { name, room }) =>
    db.prepare("UPDATE room_maps SET name = ?, room = ? WHERE id = ?").run(name, room, id)
      .changes > 0;

  const deleteRoomMap = (id) =>
    db.prepare("DELETE FROM room_maps WHERE id = ?").run(id).changes > 0;

  if (seedDefaults && !hasRows()) {
    // 初回起動時だけ既定値を投入し、既存DBは変更しない。
    saveAll(defaults);
  }

  if (getVersion() === 0) {
    bumpVersion();
  }

  return {
    checkpointWal,
    close,
    createBackup,
    getVersion,
    createMccb,
    createRoomMap,
    deleteMccb,
    deleteRoomMap,
    listRoomMaps,
    readRoomMapImage,
    readRoomMaps,
    updateRoomMap,
    readAll,
    readCollection,
    readCollectionPage,
    readCoreData,
    readDummyMccbs,
    readMccb,
    readMccbsByIds,
    saveAll,
    transaction: runImmediateTransaction,
    updateMccb,
    writeCollection,
    writeCollections,
    writeMccbs,
  };
}
