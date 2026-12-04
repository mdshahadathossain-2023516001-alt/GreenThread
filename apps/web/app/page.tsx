export default function Home() {
  return (
    <main className="wrap">
      <p className="eyebrow">GreenThread</p>
      <h1>Factory emissions and verifiable carbon passports</h1>
      <p className="muted">
        This deployment serves the GreenThread API under <code>/api/v1</code>, public passport pages under{" "}
        <code>/p/&lt;slug&gt;</code> and the signing key at <a href="/.well-known/greenthread-key">/.well-known/greenthread-key</a>.
      </p>
    </main>
  );
}
