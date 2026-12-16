package kg.echosign.mobile.data.local

import kotlinx.serialization.encodeToString

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import kg.echosign.mobile.data.remote.dto.ContributionReceiptDto
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileNotFoundException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class ContributionReceiptStorage(context: Context) {
    private val file = AtomicFile(File(context.noBackupFilesDir, "contribution-receipt.v1"))

    fun read(): List<ContributionReceiptDto> {
        val bytes = try {
            file.readFully()
        } catch (_: FileNotFoundException) {
            return emptyList()
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, NONCE_SIZE))
        val receipt = cipher.doFinal(bytes, NONCE_SIZE, bytes.size - NONCE_SIZE)
        return Json.decodeFromString<List<ContributionReceiptDto>>(receipt.decodeToString())
    }

    fun write(receipts: List<ContributionReceiptDto>) {
        if (receipts.isEmpty()) {
            file.delete()
            check(!file.baseFile.exists())
            return
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        check(cipher.iv.size == NONCE_SIZE)
        val ciphertext = cipher.doFinal(Json.encodeToString(receipts).encodeToByteArray())
        val stream = file.startWrite()
        try {
            stream.write(cipher.iv)
            stream.write(ciphertext)
            file.finishWrite(stream)
        } catch (error: Exception) {
            file.failWrite(stream)
            throw error
        }
    }

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply {
            init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build()
            )
        }.generateKey()
    }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val KEY_ALIAS = "echosign-contribution-receipt-v1"
        const val NONCE_SIZE = 12
    }
}
