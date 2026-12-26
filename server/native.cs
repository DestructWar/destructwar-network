// Windows operations for DestructWar Network: ICMP echo and gateway lookup. Nothing here changes the system.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace DestructWar
{
    public static class Ops
    {
        public static void Register()
        {
            Host.Add("ping", Echo);
            Host.Add("gateways", Gateways);
            // The first call loads assemblies. Doing that here keeps it out of the first measurement.
            using (var ping = new Ping()) { try { ping.Send(IPAddress.Loopback, 500, new byte[32], new PingOptions(64, true)); } catch (PingException) { } }
        }

        private static object Echo(Args args)
        {
            IPAddress address;
            if (!IPAddress.TryParse(args.Text("address", 64), out address)) throw new Refused("Not an IP address");
            int timeout = args.Int("timeout", 100, 10000);
            var options = new PingOptions(args.Int("ttl", 1, 255), false);
            var payload = new byte[args.Int("size", 0, 1472)];
            using (var ping = new Ping())
            {
                var watch = new Stopwatch();
                try
                {
                    watch.Start();
                    PingReply reply = ping.Send(address, timeout, payload, options);
                    watch.Stop();
                    bool answered = reply.Status == IPStatus.Success || reply.Status == IPStatus.TtlExpired || reply.Status == IPStatus.TimeExceeded;
                    return Host.Row(
                        "status", reply.Status == IPStatus.TimeExceeded ? "TtlExpired" : reply.Status.ToString(),
                        "address", reply.Address == null || reply.Address.Equals(IPAddress.Any) ? null : reply.Address.ToString(),
                        "rttMs", answered ? (object)Math.Round(watch.Elapsed.TotalMilliseconds, 3) : null,
                        "osRttMs", reply.Status == IPStatus.Success ? (object)reply.RoundtripTime : null,
                        "ttl", reply.Status == IPStatus.Success && reply.Options != null ? (object)reply.Options.Ttl : null);
                }
                catch (PingException e)
                {
                    var inner = e.InnerException as System.ComponentModel.Win32Exception;
                    return Host.Row("status", inner != null && inner.NativeErrorCode == 1231 ? "NetworkUnreachable" : "SendFailed", "address", null, "rttMs", null, "osRttMs", null, "ttl", null);
                }
            }
        }

        private static object Gateways(Args args)
        {
            var found = new List<string>();
            foreach (NetworkInterface nic in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != OperationalStatus.Up) continue;
                foreach (GatewayIPAddressInformation gateway in nic.GetIPProperties().GatewayAddresses)
                {
                    if (gateway.Address.AddressFamily != AddressFamily.InterNetwork || gateway.Address.Equals(IPAddress.Any)) continue;
                    string text = gateway.Address.ToString();
                    if (!found.Contains(text)) found.Add(text);
                }
            }
            return found;
        }
    }
}
