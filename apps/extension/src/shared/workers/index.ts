export enum WorkerScript {
  DecryptionWorker = 'decryption-worker.js',
}

export function createWorker(scriptName: WorkerScript) {
  const worker = new Worker(scriptName);
  worker.addEventListener('error', error => {
    // eslint-disable-next-line no-console
    console.error(`worker ${scriptName} failed`, error);
  });

  return worker;
}
