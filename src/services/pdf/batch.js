/** Sequential bounded-batch helper: one bad PDF never aborts its siblings. */
export async function processPdfBatchIsolated(files, handler, onFailure = async () => {}) {
  if (!Array.isArray(files) || typeof handler !== 'function' || typeof onFailure !== 'function') {
    throw new TypeError('files, handler and onFailure are required.');
  }
  const succeeded = [];
  const failed = [];
  for (const file of files) {
    try { succeeded.push({ file, value: await handler(file) }); }
    catch (error) {
      const failure = { file, error };
      failed.push(failure);
      await onFailure(file, error);
    }
  }
  return { succeeded, failed };
}
