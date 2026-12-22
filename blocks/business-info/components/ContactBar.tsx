"use client";
// Call, WhatsApp and Directions buttons: a bar fixed to the bottom of the screen on phones, a round WhatsApp button on larger
// screens. Written by Build_Core. Put it once on every public page (not on admin pages):
//   <ContactBar phone={s["contact.phone"]} whatsapp={s["contact.whatsapp"]} address={s["contact.address"]} lat={s["contact.lat"]} lng={s["contact.lng"]} />
// A button is left out when its value is not set; with nothing set it renders nothing.
import { directionsLink, telUrl, whatsappUrl } from "@/lib/local-business";

type Props = { phone?: string | null; whatsapp?: string | null; address?: string | null; lat?: string | number | null; lng?: string | number | null; message?: string };

export default function ContactBar({ phone, whatsapp, address, lat, lng, message = "Hi, I found you on your website." }: Props) {
  const call = telUrl(phone);
  const chat = whatsappUrl(whatsapp || phone, message);
  const directions = directionsLink({ address, lat, lng });
  if (!call && !chat && !directions) return null;
  const button = "flex min-h-12 flex-1 items-center justify-center gap-2 px-2 text-sm font-semibold";
  return (
    <>
      <div className="h-16 md:hidden" aria-hidden="true" />
      <nav aria-label="Contact us" className="fixed inset-x-0 bottom-0 z-40 flex border-t bg-white shadow-lg md:hidden">
        {call && (
          <a href={call} className={button + " text-gray-900"}>
            <span aria-hidden="true">📞</span> Call
          </a>
        )}
        {chat && (
          <a href={chat} target="_blank" rel="noopener noreferrer" className={button + " bg-[#25D366] text-white"}>
            <span aria-hidden="true">💬</span> WhatsApp
          </a>
        )}
        {directions && (
          <a href={directions} target="_blank" rel="noopener noreferrer" className={button + " text-gray-900"}>
            <span aria-hidden="true">📍</span> Directions
          </a>
        )}
      </nav>
      {chat && (
        <a
          href={chat}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Chat with us on WhatsApp"
          className="fixed bottom-6 right-6 z-40 hidden h-14 w-14 items-center justify-center rounded-full bg-[#25D366] text-2xl text-white shadow-lg md:flex"
        >
          <span aria-hidden="true">💬</span>
        </a>
      )}
    </>
  );
}
