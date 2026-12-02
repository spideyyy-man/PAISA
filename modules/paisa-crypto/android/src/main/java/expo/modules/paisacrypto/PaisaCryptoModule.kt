package expo.modules.paisacrypto

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * JS bridge. AsyncFunction bodies run off the JS thread, so Argon2 never blocks the UI.
 * Nothing is persisted here; keys live only for the duration of a call.
 */
class PaisaCryptoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaisaCrypto")

    AsyncFunction("argon2id") { secret: String, salt: ByteArray, memoryKiB: Int, iterations: Int, parallelism: Int ->
      val bytes = secret.toByteArray(Charsets.UTF_8)
      try {
        PaisaCrypto.argon2id(bytes, salt, PaisaCrypto.KdfParams(memoryKiB, iterations, parallelism))
      } finally {
        bytes.fill(0)
      }
    }

    AsyncFunction("wrap") { key: ByteArray, plaintext: ByteArray ->
      PaisaCrypto.wrap(key, plaintext)
    }

    AsyncFunction("unwrap") { key: ByteArray, blob: ByteArray ->
      PaisaCrypto.unwrap(key, blob)
    }

    AsyncFunction("calibrate") { targetMs: Int ->
      val p = PaisaCrypto.calibrate(targetMs.toLong())
      mapOf("m" to p.memoryKiB, "t" to p.iterations, "p" to p.parallelism, "v" to 19)
    }
  }
}
