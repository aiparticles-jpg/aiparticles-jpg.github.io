const encoder = new TextEncoder();

async function probe(run) {
  try {
    await run();
    return { status: "supported", detail: "Проверка операции выполнена успешно." };
  } catch (error) {
    const name = String(error?.name || "Error");
    if (name === "NotSupportedError" || name === "TypeError") {
      return { status: "unsupported", detail: "API или операция не поддерживается этим браузером." };
    }
    return { status: "error", detail: "Проверка завершилась ошибкой: " + name };
  }
}

async function probeAesGcm(subtle) {
  const key = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = new Uint8Array(12);
  const plaintext = encoder.encode("VoiceLink PQC capability check");
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  const decrypted = await subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  if (new TextDecoder().decode(decrypted) !== "VoiceLink PQC capability check") {
    throw new Error("AES-GCM round trip mismatch");
  }
}

async function probeHkdfSha256(subtle) {
  const material = await subtle.importKey("raw", new Uint8Array(32), "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey({
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(32),
    info: encoder.encode("voicelink-pqc-diagnostic-v1")
  }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  if (key.algorithm.name !== "AES-GCM" || key.algorithm.length !== 256) {
    throw new Error("HKDF did not derive an AES-256-GCM key");
  }
}

async function probeMlKem768(subtle) {
  if (typeof subtle.generateKey !== "function" ||
      typeof subtle.encapsulateKey !== "function" ||
      typeof subtle.decapsulateKey !== "function") {
    throw new DOMException("ML-KEM WebCrypto methods are unavailable", "NotSupportedError");
  }
  const pair = await subtle.generateKey("ML-KEM-768", false, ["encapsulateKey", "decapsulateKey"]);
  const encapsulated = await subtle.encapsulateKey("ML-KEM-768", pair.publicKey, "HKDF", false, ["deriveKey"]);
  const recovered = await subtle.decapsulateKey(
    "ML-KEM-768", pair.privateKey, encapsulated.ciphertext, "HKDF", false, ["deriveKey"]
  );
  const params = {
    name: "HKDF",
    hash: "SHA-256",
    salt: new Uint8Array(32),
    info: encoder.encode("voicelink-ml-kem-768-diagnostic-v1")
  };
  const algorithm = { name: "AES-GCM", length: 256 };
  const senderAead = await subtle.deriveKey(params, encapsulated.sharedKey, algorithm, false, ["encrypt"]);
  const recipientAead = await subtle.deriveKey(params, recovered, algorithm, false, ["decrypt"]);
  const iv = new Uint8Array(12);
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, senderAead, encoder.encode("pqc-probe"));
  const plaintext = await subtle.decrypt({ name: "AES-GCM", iv }, recipientAead, ciphertext);
  if (new TextDecoder().decode(plaintext) !== "pqc-probe") {
    throw new Error("ML-KEM encapsulation/decapsulation mismatch");
  }
}

async function probeMlDsa87(subtle) {
  const pair = await subtle.generateKey("ML-DSA-87", false, ["sign", "verify"]);
  const message = encoder.encode("VoiceLink ML-DSA-87 capability check");
  const signature = await subtle.sign("ML-DSA-87", pair.privateKey, message);
  const valid = await subtle.verify("ML-DSA-87", pair.publicKey, signature, message);
  if (!valid) throw new Error("ML-DSA-87 signature verification failed");
}

function probeFnDsa1024(subtleConstructor) {
  if (typeof subtleConstructor?.supports !== "function") {
    return {
      status: "unsupported",
      detail: "Браузер не предоставляет API проверки FN-DSA-1024; финальный FIPS 206 ещё не опубликован."
    };
  }
  try {
    const keygen = subtleConstructor.supports("generateKey", "FN-DSA-1024");
    const sign = subtleConstructor.supports("sign", "FN-DSA-1024");
    const verify = subtleConstructor.supports("verify", "FN-DSA-1024");
    if (keygen && sign && verify) {
      return {
        status: "unknown",
        detail: "Браузер заявляет операции FN-DSA-1024, но совместимость с окончательным FIPS 206 требует отдельной проверки."
      };
    }
  } catch {}
  return {
    status: "unsupported",
    detail: "Нативные операции FN-DSA-1024 не объявлены; окончательный FIPS 206 ещё не опубликован."
  };
}

/**
 * Reports actual browser-side primitive availability. Probes use temporary,
 * in-memory test keys only; they do not alter IndexedDB or application keys.
 */
export async function inspectPostQuantumCapabilities({
  cryptoObject = globalThis.crypto,
  subtleConstructor = globalThis.SubtleCrypto
} = {}) {
  const subtle = cryptoObject?.subtle;
  const randomBytes = length => {
    if (typeof cryptoObject?.getRandomValues !== "function") {
      throw new DOMException("CSPRNG unavailable", "NotSupportedError");
    }
    return cryptoObject.getRandomValues(new Uint8Array(length));
  };

  const rows = [];
  const add = (id, label, result) => rows.push({ id, label, ...result });

  add("ml-kem-768", "ML-KEM-768 · создание ключей, encapsulate и decapsulate",
    subtle ? await probe(() => probeMlKem768(subtle)) :
      { status: "unsupported", detail: "WebCrypto SubtleCrypto недоступен." });

  add("fn-dsa-1024", "FN-DSA-1024 · создание ключей, подпись и проверка",
    probeFnDsa1024(subtleConstructor));

  add("ml-dsa-87", "ML-DSA-87 · создание ключей, подпись и проверка",
    subtle ? await probe(() => probeMlDsa87(subtle)) :
      { status: "unsupported", detail: "WebCrypto SubtleCrypto недоступен." });

  add("aes-256-gcm", "AES-256-GCM · шифрование и расшифрование",
    subtle ? await probe(() => probeAesGcm(subtle)) :
      { status: "unsupported", detail: "WebCrypto SubtleCrypto недоступен." });

  add("hkdf-sha-256", "HKDF-SHA-256 · вывод 256-битного ключа",
    subtle ? await probe(() => probeHkdfSha256(subtle)) :
      { status: "unsupported", detail: "WebCrypto SubtleCrypto недоступен." });

  add("sha-256", "SHA-256 · вычисление хеша",
    subtle ? await probe(async () => {
      const digest = await subtle.digest("SHA-256", encoder.encode("VoiceLink PQC diagnostic"));
      if (digest.byteLength !== 32) throw new Error("Unexpected SHA-256 digest length");
    }) : { status: "unsupported", detail: "WebCrypto SubtleCrypto недоступен." });

  add("csprng", "Криптографический генератор случайных чисел",
    await probe(async () => {
      const bytes = randomBytes(32);
      if (bytes.byteLength !== 32) throw new Error("Unexpected CSPRNG output length");
    }));

  add("tls-pq", "TLS · постквантовый обмен ключами соединения",
    {
      status: "unknown",
      detail: "JavaScript страницы не раскрывает согласованный TLS key-exchange. Проверка не может подтвердить PQ-TLS для этого соединения."
    });

  return Object.freeze(rows.map(row => Object.freeze(row)));
}
