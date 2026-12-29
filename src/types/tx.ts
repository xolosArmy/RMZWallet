export type OpReturnApp = 'tonalli' | 'unknown'
export type SenderType = 'p2pkh' | 'p2sh' | 'unknown'

export type MessageDirection = 'sent' | 'received' | 'self' | 'service' | 'unknown'

export interface TxRecord {
  txid: string
  timestamp: number | null
  opReturnMessage?: string
  opReturnApp?: OpReturnApp
  direction: MessageDirection
  peerAddress?: string
  senderAddress?: string
  senderType?: SenderType
}
