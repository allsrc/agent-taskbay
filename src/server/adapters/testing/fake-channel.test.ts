import { channelAdapterContract } from "./channel-contract";
import { fakeChannel } from "./fake-channel";

channelAdapterContract("the fake chat", async () => fakeChannel("slack"));
channelAdapterContract("the fake mail server", async () => fakeChannel("email"));
