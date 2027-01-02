# Tonalli Wallet

![Tonalli Wallet](src/assets/brand/tonalli-wallet-logo-official.jpeg)

Verifica. Autocustodia. Libérate.

Tonalli Wallet es la marca pública oficial de este repositorio. El repositorio conserva el nombre técnico `RMZWallet` por continuidad de historial, integraciones y compatibilidad interna.

Tonalli Wallet es una wallet soberana, open source y no custodial para eCash. Tus llaves permanecen en tu dispositivo; Tonalli Wallet no custodia tus fondos y tú autorizas cada operación.

## Funciones

- eCash (XEC) para saldo, recepción, envío, comisiones y memos on-chain con OP_RETURN.
  - En **Enviar XEC**, el mensaje opcional es público. El contador admite hasta 218 bytes UTF-8. El texto se conserva completo o se pide editarlo antes de firmar. Un campo vacío o con solo espacios envía XEC sin mensaje.
  - Esta ruta admite destinos eCash P2PKH de 20 bytes, también mediante alias. Una dirección P2SH requiere otro constructor de pagos.
  - El prefijo `6d02` y el texto forman un solo bloque de datos. Desde 74 bytes de texto se usa `OP_PUSHDATA1`. Con 218 bytes, el script completo ocupa 223 bytes.
- **Tonalli Messages** en Inicio agrupa mensajes públicos por dirección eCash completa. Muestra los enviados y recibidos en orden cronológico. Pulsa **Buscar mensajes anteriores** para consultar otras 25 transacciones.
  - Si usaste un alias confirmado en Enviar XEC, se muestra durante cinco minutos en esa sesión. **Buscar alias .xec** consulta bajo petición las últimas 100 transacciones del contacto y verifica el registro con alias.ecash.mx. Si no logra confirmarlo, conserva la dirección.
  - Los enlaces HTTP y HTTPS abren otra pestaña. Verifica el dominio antes de abrirlos. La wallet no descarga vistas previas.
  - **Responder** y **Escribir de nuevo** abren el formulario con la dirección del contacto. Revisa el monto, la tarifa de red y los 55 XEC de servicio antes de enviar. Los cobros de servicio por sí solos no generan conversaciones. Las operaciones ambiguas se muestran sin opción de respuesta.
- eTokens Xolos RMZ y Firma Alpha integrados para consulta; Firma Alpha incluye mercado XEC ↔ FIRMA en Agora.
- NFTs de linaje y coleccionables cuando la configuración NFT del entorno está disponible.
- Alias .xec mediante el flujo de registro soportado por la app.
- WalletConnect v2 para dApps eCash compatibles.
- Tonalli Connect para solicitudes externas de firma.
- Multifirma eCash P2SH experimental.
- DEX / Agora en las rutas disponibles de la app; su operación puede depender de infraestructura externa, liquidez y Offer IDs válidos.
- x402 para los flujos habilitados por configuración.

Tonalli Wallet forma parte de xolosArmy Network.

## Variables de entorno

Configura estas variables en Vercel o tu entorno local:

- `VITE_PINATA_JWT` (recomendado) o `VITE_PINATA_API_KEY` + `VITE_PINATA_SECRET`
- `VITE_PINATA_GATEWAY` (opcional) para render de imágenes IPFS
- `VITE_XOLOSARMY_NFT_PARENT_TOKEN_ID` (solo scripts operativos legacy; el minter público ignora este valor y usa el trust registry canónico)
- `VITE_NFT_MINT_FEE_RECEIVER_ADDRESS` (tesorería para el fee de minteo)
- `VITE_WALLETCONNECT_PROJECT_ID` (principal, requerido para WalletConnect v2)
- `VITE_WC_PROJECT_ID` (legacy compatible; fallback si falta la principal)
- `VITE_WC_ALLOWED_DOMAINS` (opcional, lista CSV para warning anti-phishing en UI; sugerido: `teyolia.cash,www.teyolia.cash`)
- `VITE_CHRONIK_URL` (opcional, lista CSV) para consultas generales y broadcast de Chronik
- `NODE_AUTH_TOKEN` (requerido para instalación): Personal Access Token (PAT) de GitHub con permiso `read:packages`, necesario para resolver paquetes configurados para GitHub Packages (como `@xolosarmy/tonalli-memo-protocol`) en despliegues (Vercel) e instalaciones limpias.

## Dependencias y GitHub Packages

Los paquetes configurados para GitHub Packages bajo el scope `@xolosarmy` (como `@xolosarmy/tonalli-memo-protocol`) se distribuyen vía `https://npm.pkg.github.com` (otras dependencias como `@xolosarmy/tonalli-core` continúan resolviéndose directamente desde GitHub vía git).
Para instalaciones limpias (`npm ci` o `npm install`) en entornos locales, CI/CD o plataformas de despliegue como Vercel, es necesario proveer la variable de entorno `NODE_AUTH_TOKEN` con un Personal Access Token (PAT) de GitHub con alcance `read:packages`.

El archivo `.npmrc` del repositorio mapea automáticamente el registro y autenticación:
```ini
@xolosarmy:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

## WalletConnect v2 (CAIP-25)

- Namespace soportado: `ecash`
- Chain estándar soportada: `ecash:1`
- Compat legacy: también se acepta `ecash:mainnet` si la dApp lo propone
- Métodos soportados:
  - `ecash_getAddresses`
  - `ecash_signMessage`
  - `ecash_signAndBroadcastTransaction`
  - `ecash_signAndBroadcast`
- Accounts CAIP-10: `<chain>:<address>` (preferido `ecash:1:<address>`)

### Errores JSON-RPC expuestos a la dApp

- Usuario rechaza: `{ code: 4001, message: "Rechazado por el usuario." }`
- Params inválidos (`offerId` o `outputs` requeridos): `{ code: -32602, message: "Params inválidos: offerId o outputs requeridos" }`
- Método no soportado: `{ code: -32601, message: "Método no soportado" }`
- Error interno de firma/transmisión: `{ code: -32000, message: "Error al firmar/transmitir" }`

### Validación manual (dev)

- Flujo intent-only: conectar Flipstarter -> Donar -> debe abrir modal de Tonalli Wallet y firmar sin mostrar `Usa el formato txid:vout.` cuando la request solo trae `outputs`.

### Mining Gateway WalletConnect flow

1. `mining.ecash.mx` genera un URI `wc:`.
2. El usuario pega el URI `wc:` en Tonalli Wallet -> Conectar dApps.
3. El usuario aprueba la sesión de WalletConnect.
4. Mining Gateway envía `ecash_signMessage` con el challenge exacto.
5. Tonalli Wallet muestra una pantalla de aprobación `Firmar mensaje`.
6. Tonalli Wallet firma con `xolosWalletService.signMessage(message)`.
7. Tonalli Wallet devuelve `address`, `publicKey`/`pubkey`, `signature` y `challengeId`.
8. Mining Gateway verifica la firma y emite el token de sesión de minería.

## NFTs

Ver pruebas manuales sugeridas en `docs/nfts.md`.

## Tonalli Connect sign-message

Tonalli Wallet expone la ruta `/connect/sign-message` para que apps externas, como eCash México Mining Gateway, soliciten una firma de challenge sin exponer llaves privadas. El callback vuelve por hash params con `status`, `address`, `pubkey`, `signature` y `challengeId`.

Detalles y ejemplos: `docs/tonalli-connect-sign-message.md`.

## Integridad de código de xolosArmy Network

**Se admiten pull requests en todos los repositorios de xolosArmy.** Para que una fusión sea oficial, Dirección debe autorizarla con una firma de Tonalli Wallet verificable con la dirección de `xolosarmy.xec` registrada en el [RICA-001](https://ecash.mx/gobernanza/rica-001/). Una fusión sin esa firma o cuya firma no pueda verificarse con esa dirección se considera no autorizada.

<details>
<summary>Declaración oficial firmada del 2 de enero de 2027 · Tonalli Wallet</summary>

La firma adjunta acredita esta política. Cada fusión requiere su propia autorización.

```json
{
  "format": "tonalli-signed-message",
  "version": "1.0",
  "scheme": "ecash-signed-message-secp256k1",
  "address": "ecash:qzdq0q65fwnt94rlcph5kllj0xcry6e0v58zrgp7a3",
  "publicKey": "03d752bda9a941d7a8d11a5ff4f823fbad5062d322912e1d6df6de973a46fe50ba",
  "message": "DECLARACION OFICIAL DE INTEGRIDAD DE CODIGO - xolosArmy Network\nFecha: 2027-01-02\nAlcance: Todos los repositorios existentes en el GitHub de xolosArmy\nDireccion eCash: ecash:qzdq0q65fwnt94rlcph5kllj0xcry6e0v58zrgp7a3\nAlias: xolosarmy.xec\n\nPor medio de la presente, declaro que los Pull Requests (PR) estan permitidos en todos los repositorios existentes en el GitHub de xolosArmy, pero toda fusion (merge) oficial requiere autorizacion mediante una firma criptografica verificable generada desde esta cartera (ecash:qzdq0q65fwnt94rlcph5kllj0xcry6e0v58zrgp7a3, alias xolosarmy.xec) con Tonalli Wallet. Esta politica se publica como leyenda oficial en el archivo README.md de cada repositorio.\n\nCualquier fusion en los repositorios de xolosArmy que carezca de dicha firma criptografica, o cuya firma no pueda verificarse con esta direccion, no debe considerarse autorizada ni oficial.",
  "signature": "H30OYxloCAU2IhTNFxZIabcQG9AcvTp81rkCGKPZ3v7FM1DoZs0jrxVSMvEb6bMsLDsHKdkbfVdbLG7tf+oI4C0="
}
```

SHA-256 del mensaje firmado en UTF-8 (882 bytes, sin salto de línea final)

```text
12938c6f77390fee2e2e799a667f98ee9a7fe94ad67e9b2ccfa45cb5174bb64d
```

</details>
