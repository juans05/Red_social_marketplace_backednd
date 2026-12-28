/**
 * Tope por clave y ventana de tiempo (p. ej. correos anónimos por día o revisiones de archivo por persona).
 * ponytail: en memoria de cada instancia y se reinicia con cada despliegue; pasar a Redis con más de una réplica.
 */
export class Cap {
  private readonly hits = new Map<string, { n: number; until: number }>();
  constructor(private readonly max: number, private readonly ms: number) {}

  full(key: string, now = Date.now()) {
    const h = this.hits.get(key);
    return !!h && h.until > now && h.n >= this.max;
  }

  /** Cuenta un uso; false si ya se llegó al tope. */
  take(key: string, now = Date.now()) {
    let h = this.hits.get(key);
    if (!h || h.until <= now) {
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.until <= now) this.hits.delete(k);
      this.hits.set(key, (h = { n: 0, until: now + this.ms }));
    }
    if (h.n >= this.max) return false;
    h.n++;
    return true;
  }
}
