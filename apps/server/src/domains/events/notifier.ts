export function createNotifier() {
  let notified = false;
  let wakeWaiter: (() => void) | undefined;

  return {
    notify() {
      notified = true;
      wakeWaiter?.();
    },

    wait(timeout: number) {
      const { promise, resolve } = Promise.withResolvers<boolean>();

      function finishWaiting() {
        clearTimeout(timer);
        wakeWaiter = undefined;
        resolve(notified);
        notified = false;
      }

      const timer = setTimeout(finishWaiting, timeout);

      if (notified) finishWaiting();
      else wakeWaiter = finishWaiting;

      return promise;
    },
  };
}
