export function GuideModal({ onClose }) {
  return (
    <div
      class="drawer-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside class="drawer" role="dialog" aria-modal="true" aria-label="Panduan Penggunaan Kronos IDX">
        <div class="drawer-header">
          <div>
            <div class="drawer-title-row">
              <h2 class="drawer-ticker">Panduan Penggunaan</h2>
            </div>
            <div class="muted" style="font-size:12.5px;margin-top:2px">
              Cara cepat baca screener Kronos IDX &amp; indikator akumulasi LQ45
            </div>
          </div>
          <button class="drawer-close" onClick={onClose} aria-label="Tutup panduan">×</button>
        </div>

        <div class="guide-body">
          <section class="guide-section">
            <h3>Cara Pakai Cepat (3 Langkah)</h3>
            <ol class="guide-steps">
              <li>
                <strong>Saring kandidat:</strong> klik filter <strong>Akumulasi</strong> atau <strong>Bullish</strong> di atas tabel biar langsung fokus ke saham yang lagi ada dorongan beli atau proyeksi naik.
              </li>
              <li>
                <strong>Cek konsistensinya:</strong> urutkan tabel lewat kolom <strong>Kronos 5H</strong>, lalu bandingkan <strong>Jalur Naik (%)</strong> sama <strong>CMF20</strong> biar ketahuan mana yang paling solid.
              </li>
              <li>
                <strong>Buka grafiknya:</strong> klik baris atau kartu saham buat lihat candlestick 45 hari terakhir plus pita prediksi 5 hari. Sebelum ambil keputusan, tetap cek berita &amp; fundamentalnya.
              </li>
            </ol>
          </section>

          <section class="guide-section">
            <h3>Cara Baca Prediksi Kronos 5H</h3>
            <dl class="guide-dl">
              <div class="guide-item">
                <dt>Target Median (p50)</dt>
                <dd>Prediksi harga tengah untuk 5 hari bursa ke depan dari 10 simulasi model open-source <code>Kronos-small</code>.</dd>
              </div>
              <div class="guide-item">
                <dt>Pita p10 – p90</dt>
                <dd>Rentang skenario pesimis (<code>p10</code>) sampai optimis (<code>p90</code>). Makin sempit pitanya berarti simulasinya makin konsisten; makin lebar berarti pergerakannya makin fluktuatif/berisiko.</dd>
              </div>
              <div class="guide-item">
                <dt>Jalur Naik (%)</dt>
                <dd>Persentase dari 10 simulasi yang ditutup di atas harga terakhir. Misal <strong>70%</strong> artinya 7 dari 10 jalur simulasi berakhir naik.</dd>
              </div>
            </dl>
          </section>

          <section class="guide-section">
            <h3>Cara Baca Akumulasi &amp; Candlestick</h3>
            <dl class="guide-dl">
              <div class="guide-item">
                <dt>CMF20 (Chaikin Money Flow)</dt>
                <dd>Ukur tekanan dana masuk/keluar 20 hari terakhir. Di atas <strong>0</strong> (apalagi <strong>&gt; +0,10</strong>) tanda uang cenderung masuk/akumulasi; di bawah <strong>0</strong> tanda tekanan jual/distribusi.</dd>
              </div>
              <div class="guide-item">
                <dt>OBV 10H</dt>
                <dd>Arah tren volume beli vs jual 10 hari terakhir. <strong>Naik</strong> artinya dorongan beli sehat; <strong>Bullish Div</strong> berarti harga sempat turun tapi volume mulai ngumpul.</dd>
              </div>
              <div class="guide-item">
                <dt>Vol Relatif</dt>
                <dd>Perbandingan volume hari ini lawan rata-rata 20 hari. Di atas <strong>1,5x</strong> artinya lagi ramai/ada minat besar. Catatan: kalau dicek pas sesi siang, volume belum penuh sampai penutupan 16:15 WIB.</dd>
              </div>
              <div class="guide-item">
                <dt>Pola Candlestick</dt>
                <dd>Deteksi otomatis pola klasik di bar terakhir: <strong>Engulfing</strong> (bar baru nelan bar sebelumnya), <strong>Hammer</strong> (ekor bawah panjang, tanda mantul), <strong>Shooting Star</strong> (ekor atas panjang, tanda ketahan), <strong>Doji</strong> (imbang/ragu), <strong>Morning/Evening Star</strong> (pembalikan 3 bar), dan <strong>Marubozu</strong> (dorongan satu arah penuh).</dd>
              </div>
            </dl>
          </section>

          <section class="guide-section">
            <h3>Arti Badge Sinyal</h3>
            <div class="guide-badges">
              <div class="guide-badge-row">
                <span class="badge badge-acc_bullish">Akumulasi + Bullish</span>
                <span>Sinyal paling kuat: arus dana masuk (CMF/OBV positif) bareng proyeksi Kronos 5H naik.</span>
              </div>
              <div class="guide-badge-row">
                <span class="badge badge-accumulation">Akumulasi</span>
                <span>Arus dana cenderung masuk, walau proyeksi Kronos 5H masih datar.</span>
              </div>
              <div class="guide-badge-row">
                <span class="badge badge-bullish">Bullish</span>
                <span>Proyeksi Kronos 5H naik (minimal 60% jalur naik) tanpa tanda distribusi kuat.</span>
              </div>
              <div class="guide-badge-row">
                <span class="badge badge-neutral">Netral</span>
                <span>Sinyal campuran atau arah belum jelas (misal Kronos naik tapi CMF masih negatif).</span>
              </div>
              <div class="guide-badge-row">
                <span class="badge badge-bearish">Distribusi / Bearish</span>
                <span>Ada tekanan jual/arus dana keluar atau proyeksi 5 hari Kronos cenderung turun.</span>
              </div>
            </div>
          </section>

          <section class="guide-note">
            <strong>Catatan penting:</strong> Kronos IDX adalah alat bantu screening statistik dari pola harga dan volume historis, bukan sinyal beli/jual otomatis. Tetap atur manajemen risiko, cek berita emiten, dan fundamentalnya (DYOR).
          </section>
        </div>
      </aside>
    </div>
  );
}
