package expo.modules.paisacrypto

import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Pure JVM crypto used by the Expo module. No Android APIs, so it is unit-testable with plain JUnit. */
object PaisaCrypto {
  private const val NONCE_BYTES = 12
  private const val TAG_BITS = 128
  private val random = SecureRandom()

  data class KdfParams(val memoryKiB: Int, val iterations: Int, val parallelism: Int)

  /** OWASP minimum for Argon2id (m = 19 MiB, t = 2, p = 1). Never go below it. */
  val FLOOR = KdfParams(19456, 2, 1)
  private val CANDIDATES = listOf(KdfParams(65536, 3, 1), KdfParams(47104, 3, 1), KdfParams(32768, 2, 1), FLOOR)

  fun argon2id(secret: ByteArray, salt: ByteArray, params: KdfParams): ByteArray {
    require(salt.size >= 16) { "salt must be at least 16 bytes" }
    require(params.memoryKiB >= FLOOR.memoryKiB && params.iterations >= 1 && params.parallelism >= 1) { "Argon2 parameters below the minimum" }
    return argon2idRaw(secret, salt, params.memoryKiB, params.iterations, params.parallelism, null, null)
  }

  /** No parameter floor: only for RFC 9106 vectors (32 KiB, p = 4). */
  internal fun argon2idRaw(secret: ByteArray, salt: ByteArray, memoryKiB: Int, iterations: Int, parallelism: Int, pepper: ByteArray?, associated: ByteArray?): ByteArray {
    val builder = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
      .withVersion(Argon2Parameters.ARGON2_VERSION_13)
      .withMemoryAsKB(memoryKiB)
      .withIterations(iterations)
      .withParallelism(parallelism)
      .withSalt(salt)
    if (pepper != null) builder.withSecret(pepper)
    if (associated != null) builder.withAdditional(associated)
    val generator = Argon2BytesGenerator()
    generator.init(builder.build())
    val out = ByteArray(32)
    generator.generateBytes(secret, out)
    return out
  }

  /** AES-256-GCM. Output: nonce(12) ‖ ciphertext ‖ tag(16). */
  fun wrap(key: ByteArray, plaintext: ByteArray): ByteArray {
    require(key.size == 32) { "key must be 32 bytes" }
    val nonce = ByteArray(NONCE_BYTES).also(random::nextBytes)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, nonce))
    return nonce + cipher.doFinal(plaintext)
  }

  /** Returns null when the key is wrong or the blob was tampered with. */
  fun unwrap(key: ByteArray, blob: ByteArray): ByteArray? {
    if (key.size != 32 || blob.size < NONCE_BYTES + TAG_BITS / 8) return null
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BITS, blob, 0, NONCE_BYTES))
      cipher.doFinal(blob, NONCE_BYTES, blob.size - NONCE_BYTES)
    } catch (e: AEADBadTagException) {
      null
    }
  }

  /** Strongest candidate that finishes within ~1.5 × target on this device; never below FLOOR. */
  fun calibrate(targetMs: Long): KdfParams {
    val salt = ByteArray(16).also(random::nextBytes)
    val probe = "paisa-calibration".toByteArray(Charsets.UTF_8)
    try {
      for (candidate in CANDIDATES) {
        var derived: ByteArray? = null
        try {
          val start = System.nanoTime()
          derived = argon2id(probe, salt, candidate)
          val elapsedMs = (System.nanoTime() - start) / 1_000_000
          if (elapsedMs <= targetMs * 3 / 2) return candidate
        } catch (e: OutOfMemoryError) {
          // try the next, smaller candidate
        } finally {
          derived?.fill(0)
        }
      }
      return FLOOR
    } finally {
      probe.fill(0)
      salt.fill(0)
    }
  }
}
