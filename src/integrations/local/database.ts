type StoreName = 'projects' | 'assets' | 'votes';

let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('breakframe-studio', 1);
    request.onupgradeneeded = () => {
      for (const store of ['projects', 'assets', 'votes']) request.result.createObjectStore(store);
    };
    request.onsuccess = () => {
      const connection = request.result;
      connection.onversionchange = () => {
        connection.close();
        database = undefined;
      };
      resolve(connection);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close the other Studio tabs and try again.'));
  }).catch((error: unknown) => {
    database = undefined;
    throw error;
  });
  return database;
}

export async function readAll<T>(name: StoreName): Promise<T[]> {
  const connection = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = connection.transaction(name).objectStore(name).getAll();
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error);
  });
}

export async function read<T>(name: StoreName, key: string): Promise<T | undefined> {
  const connection = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = connection.transaction(name).objectStore(name).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

export async function change<T, R>(
  name: StoreName,
  key: string,
  apply: (previous: T | undefined) => { value?: T; remove?: boolean; result: R },
): Promise<R> {
  const connection = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = connection.transaction(name, 'readwrite');
    const store = tx.objectStore(name);
    const request = store.get(key);
    let result: R;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error('The local write was interrupted.'));
    request.onsuccess = () => {
      try {
        const next = apply(request.result as T | undefined);
        result = next.result;
        if (next.remove) store.delete(key);
        else if (next.value !== undefined) store.put(next.value, key);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
  });
}
