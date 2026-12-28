/**
 * Lightweight main-thread priority scheduler for PDF.js page rendering.
 * Because Antigravity MCP App CSP forbids Web Workers, PDF.js renders on the main
 * thread; serializing page renders by proximity to the active viewport page prevents
 * 4-5 preloaded pages from competing and stalling scroll/zoom/hover interactions.
 */

interface ScheduledTask {
  pageNum: number;
  run: () => Promise<void>;
  cancelled: boolean;
}

export interface PdfRenderScheduler {
  setActivePage: (pageNum: number) => void;
  schedule: (pageNum: number, run: () => Promise<void>) => () => void;
  cancel: (pageNum: number) => void;
  clear: () => void;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export function createPdfRenderScheduler(): PdfRenderScheduler {
  const pending = new Map<number, ScheduledTask>();
  let activePage = 1;
  let draining = false;

  const pickNextTask = (): ScheduledTask | null => {
    let best: ScheduledTask | null = null;
    let bestDist = Infinity;
    for (const task of pending.values()) {
      if (task.cancelled) {
        pending.delete(task.pageNum);
        continue;
      }
      const dist = Math.abs(task.pageNum - activePage);
      if (dist < bestDist || (dist === bestDist && best && task.pageNum < best.pageNum)) {
        bestDist = dist;
        best = task;
      }
    }
    if (best) {
      pending.delete(best.pageNum);
    }
    return best;
  };

  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (pending.size > 0) {
        const task = pickNextTask();
        if (!task || task.cancelled) continue;
        try {
          await task.run();
        } catch {
          // Individual page render errors or cancellations are handled inside the task
        }
        if (pending.size > 0) {
          await yieldToMainThread();
        }
      }
    } finally {
      draining = false;
      if (pending.size > 0) {
        void drain();
      }
    }
  };

  return {
    setActivePage(pageNum: number) {
      activePage = pageNum;
    },
    schedule(pageNum: number, run: () => Promise<void>) {
      const prev = pending.get(pageNum);
      if (prev) prev.cancelled = true;
      const task: ScheduledTask = { pageNum, run, cancelled: false };
      pending.set(pageNum, task);
      void drain();
      return () => {
        task.cancelled = true;
        if (pending.get(pageNum) === task) {
          pending.delete(pageNum);
        }
      };
    },
    cancel(pageNum: number) {
      const prev = pending.get(pageNum);
      if (prev) {
        prev.cancelled = true;
        pending.delete(pageNum);
      }
    },
    clear() {
      for (const task of pending.values()) {
        task.cancelled = true;
      }
      pending.clear();
    },
  };
}
