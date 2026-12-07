import { useState } from 'react';

interface FeedbackPage {
  items: { at: string; text: string }[];
  hasMore: boolean;
}

export function FeedbackInbox({
  token,
  setToken,
}: {
  token: string;
  setToken: (value: string) => void;
}) {
  const [feedback, setFeedback] = useState<FeedbackPage | null>(null);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load(nextPage: number) {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/feedback?page=${nextPage}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.status === 401) {
        setFeedback(null);
        setError('El token no es válido.');
      } else if (response.status === 503) {
        setFeedback(null);
        setError('La bandeja todavía no está habilitada.');
      } else if (!response.ok) {
        setError('No se han podido cargar los comentarios.');
      } else {
        setFeedback((await response.json()) as FeedbackPage);
        setPage(nextPage);
      }
    } catch {
      setError('No se han podido cargar los comentarios.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel feedback-inbox" aria-labelledby="feedback-title" aria-busy={busy}>
      <h2 id="feedback-title" tabIndex={-1}>
        Feedback de Telegram
      </h2>
      {feedback ? (
        <>
          <div className="filters">
            <button disabled={busy} onClick={() => void load(1)}>
              Actualizar
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setToken('');
                setFeedback(null);
                setError('');
              }}
            >
              Cerrar bandeja
            </button>
          </div>
          {feedback.items.length === 0 && (
            <p className="empty">No hay comentarios en esta página.</p>
          )}
          {feedback.items.map((item, index) => (
            <article key={`${item.at}-${index}`}>
              <time className="muted" dateTime={item.at}>
                {new Date(item.at).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })}
              </time>
              <p>{item.text}</p>
            </article>
          ))}
          {(page > 1 || feedback.hasMore) && (
            <div className="filters">
              <button disabled={busy || page === 1} onClick={() => void load(page - 1)}>
                Anterior
              </button>
              <button disabled={busy || !feedback.hasMore} onClick={() => void load(page + 1)}>
                Siguiente
              </button>
            </div>
          )}
        </>
      ) : (
        <form
          className="filters"
          onSubmit={(event) => {
            event.preventDefault();
            void load(1);
          }}
        >
          <input
            aria-label="Token de la bandeja de feedback"
            placeholder="Token de acceso"
            autoComplete="off"
            type="password"
            disabled={busy}
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
          <button disabled={busy || !token}>Abrir bandeja</button>
        </form>
      )}
      {busy && (
        <p className="muted" role="status">
          Cargando comentarios…
        </p>
      )}
      {error && (
        <p className="status bad" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
