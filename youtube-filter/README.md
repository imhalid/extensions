# Kanal Filtresi — YouTube

İstemediğin YouTube kanallarını ana sayfadan, aramalardan ve izleme sayfasının kenar çubuğundan **DOM'dan tamamen kaldırır**.

## Kurulum

1. Chrome'da `chrome://extensions` adresini aç.
2. Sağ üstten **Geliştirici modu**'nu aç.
3. **Paketlenmemiş öğe yükle**'ye bas ve bu klasörü (`youtube-filter`) seç.
4. Eklentiyi araç çubuğuna sabitle (yapboz simgesi → raptiye).

## Kullanım

- **Kartlardan:** Bir videonun üzerine gel. Kanal adının yanında küçük bir "gizle" simgesi belirir; ona bas. O kanalın sayfadaki bütün kartları animasyonla kaybolur. Alttaki bildirimden 5 saniye boyunca **Geri Al** diyebilirsin.
- **Popup'tan:** Kanal adını, `@kullanıcı` adını, kanal bağlantısını ya da `UC…` kimliğini yazıp Enter'a bas. Aynı alan listede arama da yapar.
- **Bu sayfadaki kanal:** Bir video ya da kanal sayfasındayken popup o kanalı gösterir; tek tıkla gizleyebilirsin.
- Üstteki anahtar filtreyi duraklatır. Bir kanalın kendi sayfasına girdiğinde filtre çalışmaz, yani o sayfayı bilerek açtıysan görürsün.

## GitHub Gist ile eşitleme

Popup'ın en altındaki **GitHub Gist ile eşitle** bölümünü aç.

| Ne girersen | Ne olur |
| --- | --- |
| Yalnızca gist bağlantısı | **Salt okunur:** Gist'teki kanallar her bilgisayarda gizlenir. Gist'i düzenlemek için GitHub'ı kullanırsın. |
| Gist bağlantısı + token | **İki yönlü:** Herhangi bir bilgisayarda gizlediğin ya da kaldırdığın kanal gist'e yazılır. |
| Yalnızca token | Senin için gizli (secret) bir gist oluşturulur ve bağlanır. |

- Token: GitHub → Settings → Developer settings → Personal access tokens. *Fine-grained* token oluştururken **Gists: Read and write** iznini, klasik token için `gist` kapsamını seç.
- Eşitleme 15 dakikada bir, tarayıcı açıldığında ve popup her açıldığında yapılır. **Şimdi eşitle** ile elle de tetikleyebilirsin.
- İlk bağlantıda bu bilgisayardaki liste ile gist birleştirilir.
- Salt okunur modda gist'ten gelen bir kanalı popup'tan silersen, sonraki eşitlemede geri gelir. Kalıcı silmek için gist'ten kaldır.

### Gist formatı

Düz metin (`.txt` ya da uzantısız): her satıra bir kanal. `#` ile başlayan satırlar yorumdur, ` # ` sonrası etikettir:

```text
# gizlenecek kanallar
@kanaladi        # Kanal Adı
https://www.youtube.com/@baskakanal
UCxxxxxxxxxxxxxxxxxxxxxx
Sadece Ad İle Eşleşen Kanal
```

JSON (`.json`):

```json
{
  "channels": [
    { "name": "Kanal Adı", "handle": "@kanaladi" },
    { "channelId": "UCxxxxxxxxxxxxxxxxxxxxxx" },
    "@baskakanal"
  ]
}
```

Gist'te birden fazla dosya varsa adında `kanal`, `channel`, `block` ya da `youtube` geçen dosya, yoksa ilk dosya kullanılır. Eklenti dosyaya yazarken dosyanın mevcut formatını korur.

## Nasıl eşleşir

Her kart için kanal linki (`/@handle`, `/channel/UC…`) ve görünen kanal adı okunur. İzleme sayfasının kenar çubuğundaki kartlarda link olmadığından orada **ad** ile eşleşir. Kanalı `@handle` ile eklediysen eklenti adını ilk gördüğü kartta öğrenir; adla eklediysen `@handle`'ını öğrenir.

## Bilinen kısıtlar

- **Shorts rafı:** Shorts kartlarında kanal bilgisi bulunmadığı için filtrelenemez.
- **Otomatik oynatma:** Bir sonraki video YouTube'un kendi verisinden seçildiği için otomatik oynatma engelli bir kanala geçebilir.
- **Ad çakışması:** Yalnızca adla eklenen bir kanal, aynı adı taşıyan başka kanalları da gizler.
- **Token saklama:** Token bu bilgisayarda `chrome.storage.local` içinde, şifrelenmeden saklanır. Yalnızca gist izni olan bir token kullan.
