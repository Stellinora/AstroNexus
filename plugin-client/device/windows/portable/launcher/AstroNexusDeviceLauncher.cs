using System;
using System.Diagnostics;
using System.IO;
using System.Text;

namespace AstroNexus.Portable
{
    /// <summary>
    /// Windowless Windows entry point for the portable device package. The actual setup,
    /// environment construction, supervision and logging live in bin\start-portable.ps1.
    /// This process only locates its own package, starts Windows PowerShell without a console,
    /// waits for the supervisor, and returns its exit code. It never writes the registry,
    /// system PATH, services, scheduled tasks or LOCALAPPDATA.
    /// </summary>
    internal static class Program
    {
        private static int Main(string[] args)
        {
            string binDir = AppDomain.CurrentDomain.BaseDirectory;
            if (!string.IsNullOrEmpty(binDir))
            {
                binDir = Path.GetFullPath(binDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            }
            string rootDir = binDir;
            try
            {
                rootDir = Path.GetDirectoryName(binDir) ?? binDir;
            }
            catch
            {
                rootDir = binDir;
            }

            string script = Path.Combine(binDir, "start-portable.ps1");
            if (!File.Exists(script))
            {
                WriteFallback(rootDir, "launcher start script is missing: " + script);
                return 1;
            }

            string switches = string.Empty;
            if (args != null)
            {
                foreach (string raw in args)
                {
                    string arg = (raw ?? string.Empty).Trim();
                    if (arg.Equals("--check", StringComparison.OrdinalIgnoreCase) ||
                        arg.Equals("-Check", StringComparison.OrdinalIgnoreCase))
                    {
                        switches += " -Check";
                    }
                    else if (arg.Equals("--run-once", StringComparison.OrdinalIgnoreCase) ||
                             arg.Equals("-RunOnce", StringComparison.OrdinalIgnoreCase))
                    {
                        switches += " -RunOnce";
                    }
                    else if (arg.Equals("--stop", StringComparison.OrdinalIgnoreCase) ||
                             arg.Equals("-Stop", StringComparison.OrdinalIgnoreCase))
                    {
                        switches += " -Stop";
                    }
                }
            }

            string powershell = FindPowerShell();
            if (powershell == null)
            {
                WriteFallback(rootDir, "Windows PowerShell 5.1 was not found under System32\\WindowsPowerShell\\v1.0");
                return 1;
            }

            ProcessStartInfo start = new ProcessStartInfo();
            start.FileName = powershell;
            start.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + script + "\"" + switches;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WindowStyle = ProcessWindowStyle.Hidden;
            // Keep the child's cwd local even if the package was opened from a UNC path. The
            // PowerShell script locates everything from its own PSScriptRoot, not from the cwd.
            start.WorkingDirectory = Path.GetTempPath();

            try
            {
                // Do not redirect the child: the script writes its own logs. A winexe parent has
                // no console, and CreateNoWindow keeps the PowerShell supervisor windowless.
                using (Process child = Process.Start(start))
                {
                    if (child == null)
                    {
                        WriteFallback(rootDir, "could not start Windows PowerShell for the portable supervisor");
                        return 1;
                    }
                    child.WaitForExit();
                    return child.ExitCode;
                }
            }
            catch (Exception error)
            {
                WriteFallback(rootDir, "could not start the portable supervisor: " + error.Message);
                return 1;
            }
        }

        private static string FindPowerShell()
        {
            string systemDir = null;
            try { systemDir = Environment.GetFolderPath(Environment.SpecialFolder.System); }
            catch { }
            if (string.IsNullOrEmpty(systemDir))
            {
                systemDir = Environment.GetEnvironmentVariable("SystemRoot");
                if (!string.IsNullOrEmpty(systemDir)) { systemDir = Path.Combine(systemDir, "System32"); }
            }
            if (string.IsNullOrEmpty(systemDir)) { return null; }
            string candidate = Path.Combine(systemDir, @"WindowsPowerShell\v1.0\powershell.exe");
            return File.Exists(candidate) ? candidate : null;
        }

        private static void WriteFallback(string rootDir, string message)
        {
            string line = DateTime.Now.ToString("yyyy-MM-ddTHH:mm:ss.fffK") + " [launcher] " + message + Environment.NewLine;
            try
            {
                string logDir = Path.Combine(rootDir, Path.Combine("data", "logs"));
                Directory.CreateDirectory(logDir);
                File.AppendAllText(Path.Combine(logDir, "launcher-bootstrap-error.log"), line, new UTF8Encoding(false));
                return;
            }
            catch { }
            try
            {
                string fallback = Path.Combine(Path.GetTempPath(), "AstroNexusDevicePortable-launcher-error.log");
                File.AppendAllText(fallback, line, new UTF8Encoding(false));
            }
            catch { }
        }
    }
}
