// Public MQTT transports can see the topic and payload. Derive a separate
// opaque topic and a non-exportable AES key from the private invitation.
// Anyone with the room code is a participant. Don't treat it as an identity.
const utf8=new TextEncoder(), text=new TextDecoder();
const domain=utf8.encode('nordrun/friends/mqtt/v2');
const nonceSize=12;

export async function roomPrivacy(code){
  const api=globalThis.crypto;
  if(!api?.subtle||!code)throw new Error('A secure context and a room code are required');
  const material=await api.subtle.importKey('raw',utf8.encode(code),'PBKDF2',false,['deriveBits']);
  const bits=new Uint8Array(await api.subtle.deriveBits({
    name:'PBKDF2',hash:'SHA-256',salt:domain,iterations:150000
  },material,384));
  const topic='v2-'+Array.from(bits.subarray(0,16),n=>n.toString(16).padStart(2,'0')).join('');
  const key=await api.subtle.importKey('raw',bits.subarray(16),'AES-GCM',false,['encrypt','decrypt']);
  bits.fill(0);
  const params=iv=>({name:'AES-GCM',iv,additionalData:domain});
  const codec={
    async encode(message){
      const iv=api.getRandomValues(new Uint8Array(nonceSize));
      const ciphertext=await api.subtle.encrypt(params(iv),key,utf8.encode(message));
      const packet=new Uint8Array(nonceSize+ciphertext.byteLength);
      packet.set(iv);
      packet.set(new Uint8Array(ciphertext),nonceSize);
      return packet;
    },
    async decode(packet){
      if(packet.length<nonceSize+16||packet.length>32768)throw new Error('Invalid room packet');
      const plain=await api.subtle.decrypt(params(packet.subarray(0,nonceSize)),key,packet.subarray(nonceSize));
      return text.decode(plain);
    }
  };
  return {topic,codec};
}
