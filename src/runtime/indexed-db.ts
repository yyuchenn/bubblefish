type Stores = Readonly<Record<string, IDBObjectStoreParameters | undefined>>;

function open(name: string, stores: Stores, version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = version === undefined ? indexedDB.open(name) : indexedDB.open(name, version);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error('其他窗口正在使用此数据库，请关闭后重试。'));
    };
    request.onupgradeneeded = () => {
      if (blocked) {
        request.transaction!.abort();
        return;
      }
      const database = request.result;
      for (const [store, options] of Object.entries(stores)) {
        if (!database.objectStoreNames.contains(store)) database.createObjectStore(store, options);
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (blocked) database.close();
      else resolve(database);
    };
    request.onerror = () => reject(request.error ?? new Error('数据库打开失败。'));
  });
}

/** Keep existing stores and repair missing ones in an additive version upgrade. */
export async function openDatabase(name: string, feature: string, stores: Stores) {
  const required = Object.keys(stores);
  let version: number | undefined;
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      let database: IDBDatabase;
      try {
        database = await open(name, stores, version);
      } catch (error) {
        // Another window may have advanced the version before this upgrade opened.
        if (
          version === undefined ||
          !(error instanceof DOMException) ||
          error.name !== 'VersionError'
        )
          throw error;
        version = undefined;
        continue;
      }
      if (required.every((store) => database.objectStoreNames.contains(store))) return database;
      version = database.version + 1;
      database.close();
    }
    throw new Error('数据库版本正在变化，请重试。');
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${feature}暂时不可用。${detail}`, { cause: error });
  }
}
