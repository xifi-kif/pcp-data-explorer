/** Optional IndexedDB cache. Failures are handled by AnacSource as cache misses. */
export function createFileCache(indexedDB = globalThis.indexedDB) {
  let connection;
  function open() {
    if (!indexedDB) return Promise.reject(new Error('IndexedDB non disponibile.'));
    if (!connection) connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('pcp-explorer-data', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('files');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
      request.onblocked = () => reject(new Error('Cache occupata da un’altra scheda.'));
    });
    return connection;
  }
  return {
    async get(key) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction('files').objectStore('files').get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    },
    async set(key, bytes) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const transaction = db.transaction('files', 'readwrite');
        transaction.objectStore('files').put(bytes, key);
        transaction.oncomplete = () => resolve();
        transaction.onabort = transaction.onerror = () => reject(transaction.error);
      });
    }
  };
}
