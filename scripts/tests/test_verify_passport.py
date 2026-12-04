import json
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
from verify_passport import canonicalize, verify  # noqa: E402

VECTOR = json.loads((ROOT / "packages/passport/test/vector.json").read_text(encoding="utf-8"))


def test_python_canonical_matches_typescript():
    assert canonicalize(VECTOR["payload"]) == VECTOR["expected_canonical"]


def test_numbers_follow_ecmascript():
    cases = {0.1: "0.1", 100.0: "100", 1e21: "1e+21", 1e-7: "1e-7", 0.00001: "0.00001",
             -2.5: "-2.5", 123456789012: "123456789012", 1.5e300: "1.5e+300", 5e-324: "5e-324",
             0.000001: "0.000001", 1e20: "100000000000000000000", 61.38: "61.38"}
    for x, want in cases.items():
        assert canonicalize(x) == want, (x, canonicalize(x), want)


def test_signature_from_node_verifies_in_python():
    """Sign with the TypeScript module (Node) and verify with Python."""
    script = """
    import { generateKeyPairSync } from "node:crypto";
    import { importPrivateKey, signPassport, toBase64Url } from "./packages/passport/src/index.ts";
    import { readFileSync } from "node:fs";
    const v = JSON.parse(readFileSync("packages/passport/test/vector.json", "utf8"));
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const key = await importPrivateKey(toBase64Url(new Uint8Array(privateKey.export({format: "der", type: "pkcs8"}))));
    const s = await signPassport(v.payload, key);
    console.log(JSON.stringify({ ...s, publicKey: toBase64Url(new Uint8Array(publicKey.export({format: "der", type: "spki"})).slice(-32)) }));
    """
    out = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True)
    s = json.loads(out.stdout)
    ok = verify(VECTOR["payload"], s["sha256"], s["signature"], s["publicKey"])
    assert ok["verified"], ok
    tampered = json.loads(json.dumps(VECTOR["payload"]).replace("61.38", "61.39"))
    bad = verify(tampered, s["sha256"], s["signature"], s["publicKey"])
    assert not bad["verified"] and not bad["hash_matches"]
