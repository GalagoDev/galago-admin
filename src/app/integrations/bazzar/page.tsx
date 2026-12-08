import Link from "next/link";

export default function BazzarIntegrationPage() {
  return (
    <main className="min-h-screen bg-[#09090b] px-4 py-6 text-neutral-50 lg:pl-72 lg:pr-8">
      <Link href="/orders" className="text-sm text-neutral-400 hover:text-white">← Narudžbe</Link>
      <h1 className="mt-6 text-2xl font-semibold">Prodaja na Bazzaru je isključena u Galago panelu</h1>
      <p className="mt-2 text-neutral-400">Bazzar na postojećem XML linku dobija prazan katalog za deaktivaciju svih ponuda.</p>
    </main>
  );
}
