import { createContext } from 'svelte';
import type { AuthStore } from './auth/store.svelte';
import type { ChatStore } from './chat/store.svelte';
import type { HistoryStore } from './history/store.svelte';

/*
 * The app-wide stores. The root layout creates one of each and sets them here, so they
 * survive navigation between `/` and `/c/[id]`; components read them with the getters.
 */
export const [getAuth, setAuth] = createContext<AuthStore>();
export const [getHistory, setHistory] = createContext<HistoryStore>();
export const [getChat, setChat] = createContext<ChatStore>();
