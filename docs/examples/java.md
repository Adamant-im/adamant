# Java Examples

These examples follow the JavaScript implementation in the ADAMANT node (`helpers/ed.js`, `helpers/accounts.js` and `getBytes` in `logic/transaction.js`). They need Java 11 or later and [Bouncy Castle](https://www.bouncycastle.org/download/bouncy-castle-java/) (`org.bouncycastle:bcprov-jdk18on`) for Ed25519.

::: danger Never reuse a published passphrase
Anyone can spend funds sent to an account whose passphrase appears in documentation, code or logs. The test passphrase on this page is public: never send funds to its address `U5450667915320866213`. The address `U608202877917124896` used by earlier versions of this page is public too.
:::

## Generating an ADAMANT account

An ADAMANT account is a 12-word [BIP-39](https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki) English mnemonic. The mnemonic is the passphrase the user keeps; every ADAMANT wallet opens the account from it. The key pair is derived from the passphrase:

1. Generate 128 bits of entropy with `SecureRandom.nextBytes` and encode them as a BIP-39 mnemonic.
2. Derive the BIP-39 seed: PBKDF2-HMAC-SHA512 with the NFKD-normalized mnemonic as the password, `"mnemonic"` as the salt, 2048 iterations and a 64-byte result.
3. Hash the 64-byte seed with SHA-256. The 32-byte result is the Ed25519 seed (the private key).
4. The address is `U` followed by the first 8 bytes of SHA-256(public key), in reverse order, read as an unsigned integer.

Encoding the mnemonic needs the official BIP-39 English wordlist, [`english.txt`](https://github.com/bitcoin/bips/blob/master/bip-0039/english.txt). Check the file before you use it: it has 2048 lines, and its SHA-256 is `2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda`.

```java
/** 128 bits of entropy from SecureRandom, encoded as a 12-word BIP-39 mnemonic. */
static String generateMnemonic(List<String> wordlist) throws Exception {
    if (wordlist.size() != 2048) {
        throw new IllegalArgumentException("BIP-39 wordlist must have 2048 words");
    }

    byte[] entropy = new byte[16];
    new SecureRandom().nextBytes(entropy);

    // 128 entropy bits + the first 4 bits of SHA-256(entropy) = 132 bits = 12 x 11 bits.
    byte checksum = sha256(entropy)[0];
    BigInteger bits = new BigInteger(1, entropy).shiftLeft(4).or(BigInteger.valueOf((checksum & 0xff) >> 4));

    List<String> words = new ArrayList<>();
    for (int i = 11; i >= 0; i--) {
        words.add(wordlist.get(bits.shiftRight(i * 11).intValue() & 0x7ff));
    }
    return String.join(" ", words);
}

/** ADAMANT key derivation: BIP-39 seed (PBKDF2-HMAC-SHA512), then SHA-256, as the Ed25519 seed. */
static byte[] ed25519SeedFromMnemonic(String mnemonic) throws Exception {
    String normalized = Normalizer.normalize(mnemonic, Normalizer.Form.NFKD);
    byte[] salt = Normalizer.normalize("mnemonic", Normalizer.Form.NFKD).getBytes(StandardCharsets.UTF_8);
    PBEKeySpec spec = new PBEKeySpec(normalized.toCharArray(), salt, 2048, 512);
    byte[] bip39Seed = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512").generateSecret(spec).getEncoded();
    return sha256(bip39Seed);
}

/** "U" + the first 8 bytes of SHA-256(publicKey), reversed, as an unsigned integer. */
static String getAdmAddress(byte[] publicKey) throws Exception {
    byte[] hash = sha256(publicKey);
    byte[] temp = new byte[8];
    for (int i = 0; i < 8; i++) {
        temp[i] = hash[7 - i];
    }
    return "U" + new BigInteger(1, temp);
}
```

Derive the key pair with Bouncy Castle:

```java
byte[] seed = ed25519SeedFromMnemonic(mnemonic);
Ed25519PrivateKeyParameters privateKey = new Ed25519PrivateKeyParameters(seed, 0);
byte[] publicKey = privateKey.generatePublicKey().getEncoded();
String address = getAdmAddress(publicKey);
```

## Signing Transactions

All transactions in the ADAMANT blockchain are signed with Ed25519. The signature covers the SHA-256 hash of the transaction bytes. For a type 0 transfer without an asset, the bytes are:

| Field | Size | Encoding |
| --- | --- | --- |
| `type` | 1 byte | `0` |
| `timestamp` | 4 bytes | little-endian, seconds since the ADAMANT epoch (2017-09-02 17:00:00 UTC) |
| `senderPublicKey` | 32 bytes | raw key |
| `recipientId` | 8 bytes | the number after `U`, big-endian, left-padded with zeros |
| `amount` | 8 bytes | little-endian, in 1/10<sup>8</sup> ADM |

Other transaction types add their asset bytes after `amount`. See `getBytes` in [`logic/transaction.js`](https://github.com/Adamant-im/adamant/blob/master/logic/transaction.js) and the asset types in `logic/`.

```java
/** Signed bytes of a type 0 transfer without asset, requester or second signature. */
static byte[] getTransferBytes(long timestamp, byte[] senderPublicKey, String recipientId, long amount) {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    out.write(0); // type, 1 byte
    writeLittleEndian(out, timestamp, 4); // ADAMANT epoch seconds, 4 bytes
    out.write(senderPublicKey, 0, senderPublicKey.length); // 32 bytes
    out.write(recipientBytes(recipientId), 0, 8); // 8 bytes, big-endian
    writeLittleEndian(out, amount, 8); // 8 bytes
    return out.toByteArray();
}

/** The numeric part of the recipient address as exactly 8 big-endian bytes. */
static byte[] recipientBytes(String recipientId) {
    byte[] raw = new BigInteger(recipientId.substring(1)).toByteArray();
    byte[] result = new byte[8];
    // toByteArray() may add a sign byte (9 bytes) or return fewer than 8 bytes.
    int length = Math.min(raw.length, 8);
    System.arraycopy(raw, raw.length - length, result, 8 - length, length);
    return result;
}
```

Hash the bytes and sign the hash with the private key, then convert the signature to a hex string:

```java
byte[] hash = sha256(getTransferBytes(timestamp, publicKey, recipientId, amount));
Ed25519Signer signer = new Ed25519Signer();
signer.init(true, privateKey);
signer.update(hash, 0, hash.length);
String signature = Hex.toHexString(signer.generateSignature());
```

Send the signed transaction to [`POST /api/transactions/process`](../api-endpoints/transactions.md#register-token-transfer-transaction). The node never needs the passphrase.

## Full example

The program below derives the account of the published test passphrase and signs two transfers of 1 ADM: one to a recipient above 2<sup>56</sup> and one below it. Run it with `generate english.txt` to create a new passphrase instead.

```sh
javac -cp bcprov-jdk18on-1.79.jar AdmOfflineSign.java
java -cp bcprov-jdk18on-1.79.jar:. AdmOfflineSign 290000000
java -cp bcprov-jdk18on-1.79.jar:. AdmOfflineSign generate english.txt
```

```java
import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;
import org.bouncycastle.util.encoders.Hex;

public class AdmOfflineSign {
    // ADAMANT epoch: 2017-09-02T17:00:00Z
    private static final long ADM_EPOCH_MS = 1504371600000L;

    // Published test vector. Never send funds to its address: anyone can spend them.
    private static final String TEST_MNEMONIC =
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

    public static void main(String[] args) throws Exception {
        if (args.length == 2 && args[0].equals("generate")) {
            // args[1]: path to the BIP-39 English wordlist (english.txt)
            List<String> wordlist = Files.readAllLines(Path.of(args[1]), StandardCharsets.UTF_8);
            System.out.println("New passphrase: " + generateMnemonic(wordlist));
            return;
        }

        String mnemonic = TEST_MNEMONIC;
        byte[] seed = ed25519SeedFromMnemonic(mnemonic);
        Ed25519PrivateKeyParameters privateKey = new Ed25519PrivateKeyParameters(seed, 0);
        byte[] publicKey = privateKey.generatePublicKey().getEncoded();
        String senderId = getAdmAddress(publicKey);

        System.out.println("publicKey: " + Hex.toHexString(publicKey));
        System.out.println("address:   " + senderId);

        // Pass a timestamp to reproduce the documented vectors; by default sign with the current time.
        long timestamp = args.length > 0 ? Long.parseLong(args[0]) : (System.currentTimeMillis() - ADM_EPOCH_MS) / 1000;
        long amount = 100_000_000L; // 1 ADM in 1/10^8 units

        for (String recipientId : new String[] { "U5456189205862450820", "U1234567890" }) {
            byte[] bytes = getTransferBytes(timestamp, publicKey, recipientId, amount);
            byte[] hash = sha256(bytes);

            Ed25519Signer signer = new Ed25519Signer();
            signer.init(true, privateKey);
            signer.update(hash, 0, hash.length);
            String signature = Hex.toHexString(signer.generateSignature());

            System.out.println("hash:      " + Hex.toHexString(hash));
            System.out.println("signature: " + signature);
            System.out.println(String.format(
                "{\"transaction\":{\"type\":0,\"amount\":%d,\"senderId\":\"%s\",\"senderPublicKey\":\"%s\","
                    + "\"recipientId\":\"%s\",\"timestamp\":%d,\"signature\":\"%s\"}}",
                amount, senderId, Hex.toHexString(publicKey), recipientId, timestamp, signature));
        }
    }

    /** 128 bits of entropy from SecureRandom, encoded as a 12-word BIP-39 mnemonic. */
    static String generateMnemonic(List<String> wordlist) throws Exception {
        if (wordlist.size() != 2048) {
            throw new IllegalArgumentException("BIP-39 wordlist must have 2048 words");
        }

        byte[] entropy = new byte[16];
        new SecureRandom().nextBytes(entropy);

        // 128 entropy bits + the first 4 bits of SHA-256(entropy) = 132 bits = 12 x 11 bits.
        byte checksum = sha256(entropy)[0];
        BigInteger bits = new BigInteger(1, entropy).shiftLeft(4).or(BigInteger.valueOf((checksum & 0xff) >> 4));

        List<String> words = new ArrayList<>();
        for (int i = 11; i >= 0; i--) {
            words.add(wordlist.get(bits.shiftRight(i * 11).intValue() & 0x7ff));
        }
        return String.join(" ", words);
    }

    /** ADAMANT key derivation: BIP-39 seed (PBKDF2-HMAC-SHA512), then SHA-256, as the Ed25519 seed. */
    static byte[] ed25519SeedFromMnemonic(String mnemonic) throws Exception {
        String normalized = Normalizer.normalize(mnemonic, Normalizer.Form.NFKD);
        byte[] salt = Normalizer.normalize("mnemonic", Normalizer.Form.NFKD).getBytes(StandardCharsets.UTF_8);
        PBEKeySpec spec = new PBEKeySpec(normalized.toCharArray(), salt, 2048, 512);
        byte[] bip39Seed = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512").generateSecret(spec).getEncoded();
        return sha256(bip39Seed);
    }

    /** "U" + the first 8 bytes of SHA-256(publicKey), reversed, as an unsigned integer. */
    static String getAdmAddress(byte[] publicKey) throws Exception {
        byte[] hash = sha256(publicKey);
        byte[] temp = new byte[8];
        for (int i = 0; i < 8; i++) {
            temp[i] = hash[7 - i];
        }
        return "U" + new BigInteger(1, temp);
    }

    /** Signed bytes of a type 0 transfer without asset, requester or second signature. */
    static byte[] getTransferBytes(long timestamp, byte[] senderPublicKey, String recipientId, long amount) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(0); // type, 1 byte
        writeLittleEndian(out, timestamp, 4); // ADAMANT epoch seconds, 4 bytes
        out.write(senderPublicKey, 0, senderPublicKey.length); // 32 bytes
        out.write(recipientBytes(recipientId), 0, 8); // 8 bytes, big-endian
        writeLittleEndian(out, amount, 8); // 8 bytes
        return out.toByteArray();
    }

    /** The numeric part of the recipient address as exactly 8 big-endian bytes. */
    static byte[] recipientBytes(String recipientId) {
        byte[] raw = new BigInteger(recipientId.substring(1)).toByteArray();
        byte[] result = new byte[8];
        // toByteArray() may add a sign byte (9 bytes) or return fewer than 8 bytes.
        int length = Math.min(raw.length, 8);
        System.arraycopy(raw, raw.length - length, result, 8 - length, length);
        return result;
    }

    static void writeLittleEndian(ByteArrayOutputStream out, long value, int size) {
        for (int i = 0; i < size; i++) {
            out.write((int) (value >>> (8 * i)) & 0xff);
        }
    }

    static byte[] sha256(byte[] data) throws Exception {
        return MessageDigest.getInstance("SHA-256").digest(data);
    }
}
```

## Test vector

Use these values to check an implementation. They were computed with the ADAMANT node code and reproduced by the program above with timestamp `290000000`.

| Value | |
| --- | --- |
| Passphrase | `abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about` |
| Ed25519 seed | `62a772f85e4be6226108b56c0b1cf935c2490e434adec864fe47b189f1ed517d` |
| Public key | `58032e75cd5ee0bbcacbed1e38c3da4bf0f162aba2d7513d2d2fba2184327bd3` |
| Address | `U5450667915320866213` |

Transfer of 1 ADM (`amount` `100000000`) at timestamp `290000000`:

| Recipient | Bytes | Hash | Signature | ID |
| --- | --- | --- | --- | --- |
| `U5456189205862450820` | `00800c491158032e75cd5ee0bbcacbed1e38c3da4bf0f162aba2d7513d2d2fba2184327bd34bb8472cb2c0868400e1f50500000000` | `f8196de32c2240f58f27e4641f2fce4916b2066ec91dd070d83422b588d434e0` | `8f3896eed02dec037f53f963c9ab11bc09a9c64e7709ee0875eab2f25f1da24e76aa4f31daf1b704c51920def7808668df2513caf7b07b3b5dd29c484b00ff0f` | `5756132611888532579` |
| `U1234567890` | `00800c491158032e75cd5ee0bbcacbed1e38c3da4bf0f162aba2d7513d2d2fba2184327bd300000000499602d200e1f50500000000` | `057eb5d674602fd30cb12f999e514e0fff16db26dcf4b452fb5457cff4564a44` | `b7d069f7f7e4b41fd82bb43aff82bfe5fadbc504d4e72c913c5865591fb36ee8596e5e7421fc8ecb9e483c761f3437da883ede589b2b9eca55c9a870d2e05b07` | `18001831399229821235` |

The transaction ID is the first 8 bytes of SHA-256 over the signed bytes followed by the signature, reversed and read as an unsigned integer.
