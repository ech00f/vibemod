import { useEffect, useRef, useState } from "react";
import { errorText, isAbort } from "./api.ts";
import { nextPage } from "./pagination.ts";
import type { Page } from "./pagination.ts";

export function useResource<T>(
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>,
) {
  const loader = useRef(load);
  loader.current = load;
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    key: string | null;
    data: T | null;
    loading: boolean;
    error: string | null;
  }>({ key: null, data: null, loading: false, error: null });
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    setState((previous) => ({
      key,
      data: previous.key === key ? previous.data : null,
      loading: true,
      error: null,
    }));
    loader
      .current(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ key, data, loading: false, error: null });
      })
      .catch((error) => {
        if (!controller.signal.aborted && !isAbort(error))
          setState((previous) => ({
            ...previous,
            loading: false,
            error: errorText(error),
          }));
      });
    return () => controller.abort();
  }, [key, revision]);
  const visible =
    key === null || state.key !== key
      ? { data: null, loading: key !== null, error: null }
      : state;
  return {
    ...visible,
    reload: () => setRevision((value) => value + 1),
    update: (updater: (data: T) => T) =>
      setState((previous) =>
        previous.key === key && previous.data !== null
          ? { ...previous, data: updater(previous.data) }
          : previous,
      ),
  };
}

export function usePagedResource<T extends { id: string }>(
  key: string | null,
  loadFirst: (signal: AbortSignal) => Promise<Page<T>>,
  loadNext: (cursor: string, signal: AbortSignal) => Promise<T[]>,
) {
  const resource = useResource(key, loadFirst);
  const loader = useRef(loadNext);
  loader.current = loadNext;
  const pending = useRef<AbortController | null>(null);
  const [more, setMore] = useState<{ key: string | null; loading: boolean; error: string | null }>({ key, loading: false, error: null });
  useEffect(() => {
    setMore({ key, loading: false, error: null });
    return () => { pending.current?.abort(); pending.current = null; };
  }, [key]);
  async function loadMore() {
    if (!key || pending.current || resource.loading || !resource.data?.hasMore || !resource.data.cursor) return;
    const controller = new AbortController();
    pending.current = controller;
    setMore({ key, loading: true, error: null });
    try {
      const items = await loader.current(resource.data.cursor, controller.signal);
      if (!controller.signal.aborted) resource.update(current => nextPage(current, items));
    } catch (error) {
      if (!controller.signal.aborted && !isAbort(error)) setMore({ key, loading: false, error: errorText(error) });
    } finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setMore(current => ({ ...current, loading: false }));
    }
  }
  return {
    ...resource,
    moreLoading: more.key === key && more.loading,
    moreError: more.key === key ? more.error : null,
    loadMore,
    reload: () => {
      pending.current?.abort(); pending.current = null;
      setMore({ key, loading: false, error: null });
      resource.reload();
    },
  };
}

export function useMutationSignal() {
  const controllers = useRef(new Set<AbortController>());
  useEffect(
    () => () => {
      controllers.current.forEach((controller) => controller.abort());
      controllers.current.clear();
    },
    [],
  );
  return () => {
    const controller = new AbortController();
    controllers.current.add(controller);
    return {
      signal: controller.signal,
      done: () => controllers.current.delete(controller),
    };
  };
}
