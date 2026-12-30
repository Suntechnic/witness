// Проверка только публичного контрольного примера. Код не получает ключей пользователей.
import sodium from 'libsodium-wrappers-sumo';
import jcs from 'canonicalize';

export async function verify(vector) {
  await sodium.ready;
  function expect(ok, name) {
    if (!ok) throw new Error('Проверка не пройдена: ' + name);
  }
  const bytes = x => new TextEncoder().encode(jcs(x));
  const encode = x => sodium.to_base64(x, sodium.base64_variants.URLSAFE_NO_PADDING);
  const decode = x => sodium.from_base64(x, sodium.base64_variants.URLSAFE_NO_PADDING);
  const master = Uint8Array.from({ length: 32 }, (_, i) => i);
  const seed = (id, context) => sodium.crypto_kdf_derive_from_key(32, id, context, master);
  const box = sodium.crypto_box_seed_keypair(seed(1, 'WITBOX01'));
  const sign = sodium.crypto_sign_seed_keypair(seed(2, 'WITSIG01'));
  const { challenge, proof, page, export: file } = vector;
  expect(encode(box.publicKey) === vector.boxPk, 'ключ шифрования');
  expect(encode(sign.publicKey) === vector.signPk, 'ключ проверки');
  expect(challenge.nonce === proof.nonce && page.chatId === challenge.chatId, 'контекст');
  const signature = sodium.crypto_sign_detached(bytes(challenge), sign.privateKey);
  expect(encode(signature) === proof.signature, 'подпись');
  const valid = c => sodium.crypto_sign_verify_detached(decode(proof.signature), bytes(c), sign.publicKey);
  expect(valid(challenge) && !valid({ ...challenge, after: 1 }), 'привязка границ чтения');
  expect(page.through === 7 && page.rows.length === 7 && !page.more, 'число записей');
  let head = encode(new Uint8Array(32));
  const records = [];
  for (const row of page.rows) {
    const cipher = decode(row.ciphertext);
    const plain = sodium.crypto_box_seal_open(cipher, box.publicKey, box.privateKey);
    const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
    const digest = encode(sodium.crypto_generichash(32, plain));
    expect(sodium.memcmp(plain, bytes(record)), 'канонизация');
    expect(record.v === 1 && record.chatId === page.chatId, 'версия и чат');
    expect(record.seq === records.length + 1 && record.seq === row.seq, 'номер');
    expect(record.receivedAt === row.receivedAt && digest === row.digest, 'метаданные');
    expect(record.prev === head && decode(record.nonce).length === 16, 'связность');
    head = digest;
    records.push({ record, digest });
  }
  expect(head === page.head, 'голова');
  const expected = { format: 'witness.export.v1', chatId: page.chatId, through: 7, head, records };
  expect(jcs(file) === jcs(expected), 'экспорт');
  const altered = decode(page.rows[1].ciphertext);
  altered[altered.length - 1] ^= 1;
  let rejected = false;
  try {
    rejected = !sodium.crypto_box_seal_open(altered, box.publicKey, box.privateKey);
  } catch {
    rejected = true;
  }
  expect(rejected, 'отклонение повреждённой записи');
  return head;
}
