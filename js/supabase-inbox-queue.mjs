// A single FIFO for every operation that mutates inbox/contact processing state.
// The tail absorbs failures so one rejected task cannot permanently block later work.
export function createSerialTaskQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  };
}
