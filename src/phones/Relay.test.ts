import { expect, it } from "vitest";
import { relayAddress } from "./Relay";

it.each([
  ["https://relay.example.com", "https://relay.example.com"],
  [" https://Relay.example.com/ ", "https://relay.example.com"],
  ["relay.example.com:8443", "https://relay.example.com:8443"],
  ["https://relay.example.com:443", "https://relay.example.com"],
  ["http://relay.example.com", null],
  ["https://relay.example.com/path", null],
  ["https://relay.example.com?x", null],
  ["https://relay.example.com#x", null],
  ["https://me:pw@relay.example.com", null],
  ["not an address", null],
  ["", null],
])("reads %j as a relay's address only when it is one", (text, address) => expect(relayAddress(text)).toBe(address));
