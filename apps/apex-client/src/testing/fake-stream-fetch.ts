/**
 * Pour les tests d'un flux d'événements (chore/api/event-stream.ts) : un fetch qui ne part nulle part, et dont
 * le test écrit les réponses. Chaque appel devient une connexion, que le test ouvre (un flux
 * `text/event-stream`), refuse (un autre statut), fait écrire, terminer ou tomber.
 */
export type FakeConnection = {
  readonly url: string;
  /** Les en-têtes envoyés, noms en minuscules. */
  readonly headers: Readonly<Record<string, string>>;
  /** Le client a fermé la connexion (désabonnement, plus rien reçu depuis une minute). */
  readonly aborted: boolean;
  /** Le serveur ouvre le flux : 200, `text/event-stream`. */
  open(): void;
  /** Le serveur écrit dans le flux. */
  write(text: string): void;
  /** Le serveur écrit des octets (un caractère coupé entre deux morceaux…). */
  writeBytes(bytes: Uint8Array): void;
  /** Le serveur termine le flux. */
  end(): void;
  /** La connexion tombe : réseau coupé, avant ou après l'ouverture. */
  drop(): void;
  /** Le serveur répond autre chose qu'un flux : un refus en JSON, la page d'un proxy… */
  respond(status: number, contentType?: string): void;
};

export type FakeStreamFetch = {
  /** À fournir pour STREAM_FETCH. */
  readonly fetch: typeof globalThis.fetch;
  /** Les connexions demandées, dans l'ordre. */
  readonly connections: readonly FakeConnection[];
  /** La dernière connexion demandée. */
  last(): FakeConnection;
};

type Read = { done: false; value: Uint8Array } | { done: true; value: undefined };

const aborted = () => new DOMException('The operation was aborted.', 'AbortError');

export function fakeStreamFetch(): FakeStreamFetch {
  const connections: FakeConnection[] = [];

  const fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      let answered = false;
      let isAborted = false;
      const queue: (Read | Error)[] = [];
      let waiting: { resolve(read: Read): void; reject(error: Error): void } | null = null;

      // Ce que le serveur écrit arrive au lecteur, tout de suite s'il attend, sinon à sa prochaine lecture.
      const deliver = (item: Read | Error) => {
        const reader = waiting;
        if (!reader) return void queue.push(item);
        waiting = null;
        if (item instanceof Error) reader.reject(item);
        else reader.resolve(item);
      };

      const body = {
        getReader: () => ({
          read: () =>
            new Promise<Read>((resolveRead, rejectRead) => {
              const next = queue.shift();
              if (next instanceof Error) rejectRead(next);
              else if (next) resolveRead(next);
              else waiting = { resolve: resolveRead, reject: rejectRead };
            }),
          cancel: async () => undefined,
        }),
        cancel: async () => undefined,
      };

      const answer = (status: number, contentType: string, withBody: boolean) => {
        if (answered) throw new Error('Cette connexion a déjà sa réponse');
        answered = true;
        resolve({
          ok: status >= 200 && status < 300,
          status,
          headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
          body: withBody ? body : null,
        } as unknown as Response);
      };

      init?.signal?.addEventListener('abort', () => {
        isAborted = true;
        if (answered) deliver(aborted());
        else {
          answered = true;
          reject(aborted());
        }
      });

      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, name) => (headers[name.toLowerCase()] = value));

      connections.push({
        url: String(input),
        headers,
        get aborted() {
          return isAborted;
        },
        open: () => answer(200, 'text/event-stream', true),
        write: (text) => deliver({ done: false, value: new TextEncoder().encode(text) }),
        writeBytes: (bytes) => deliver({ done: false, value: bytes }),
        end: () => deliver({ done: true, value: undefined }),
        drop: () => {
          if (answered) deliver(new TypeError('network error'));
          else {
            answered = true;
            reject(new TypeError('Failed to fetch'));
          }
        },
        respond: (status, contentType = 'application/json') => answer(status, contentType, true),
      });
    })) as typeof globalThis.fetch;

  return {
    fetch,
    connections,
    last: () => {
      const connection = connections.at(-1);
      if (!connection) throw new Error('Aucune connexion demandée');
      return connection;
    },
  };
}
