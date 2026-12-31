/**
 * How he shows himself over Bluetooth. The part of Espressif that he uses (`protocomm`) has one service, and an address for each endpoint. It makes
 * them from the address of the service: only the last four digits of its first group are different.
 *
 * The iPhone's sheet finds him by the service, because he says it all the time while he's awake.
 */
export const air = {
  service: "27260000-3a3a-4710-bcca-0040e30d75e6",
  endpoints: {
    session: "27260001-3a3a-4710-bcca-0040e30d75e6",
    home: "27260002-3a3a-4710-bcca-0040e30d75e6",
  },
} as const;
