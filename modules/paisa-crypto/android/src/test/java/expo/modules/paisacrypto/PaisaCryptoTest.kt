package expo.modules.paisacrypto

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PaisaCryptoTest {
  private fun hex(s: String) = s.replace(" ", "").chunked(2).map { it.toInt(16).toByte() }.toByteArray()

  /** RFC 9106 §5.3 Argon2id test vector. */
  @Test
  fun argon2idMatchesRfc9106Vector() {
    val tag = PaisaCrypto.argon2idRaw(
      secret = ByteArray(32) { 0x01 },
      salt = ByteArray(16) { 0x02 },
      memoryKiB = 32,
      iterations = 3,
      parallelism = 4,
      pepper = ByteArray(8) { 0x03 },
      associated = ByteArray(12) { 0x04 },
    )
    assertArrayEquals(hex("0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659"), tag)
  }

  @Test
  fun wrapRoundTripsAndDetectsTampering() {
    val key = ByteArray(32) { it.toByte() }
    val dek = ByteArray(32) { (255 - it).toByte() }
    val blob = PaisaCrypto.wrap(key, dek)
    assertEquals(12 + 32 + 16, blob.size)
    assertArrayEquals(dek, PaisaCrypto.unwrap(key, blob))
    assertNull(PaisaCrypto.unwrap(ByteArray(32), blob))
    blob[20] = (blob[20].toInt() xor 1).toByte()
    assertNull(PaisaCrypto.unwrap(key, blob))
  }

  @Test(expected = IllegalArgumentException::class)
  fun rejectsParametersBelowFloor() {
    PaisaCrypto.argon2id("x".toByteArray(), ByteArray(16), PaisaCrypto.KdfParams(1024, 1, 1))
  }

  @Test
  fun calibrationNeverGoesBelowFloor() {
    val p = PaisaCrypto.calibrate(1)
    assert(p.memoryKiB >= PaisaCrypto.FLOOR.memoryKiB && p.iterations >= PaisaCrypto.FLOOR.iterations)
  }
}
