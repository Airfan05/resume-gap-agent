using System.Diagnostics;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ResumeGapAgent;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new HostWindow());
    }
}

internal sealed class HostWindow : Form
{
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill, Visible = false };
    private readonly Label _status = new()
    {
        Dock = DockStyle.Fill,
        TextAlign = ContentAlignment.MiddleCenter,
        Text = "Starting the local agent\u2026"
    };

    private Process? _server;
    private int _port;
    private string _root = "";
    private string _password = "";
    private string _usersFile = "";
    private string _sessionToken = "";
    private TaskCompletionSource _listening = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly StringBuilder _serverLog = new();

    public HostWindow()
    {
        Text = "Resume Gap Agent";
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1280, 900);
        MinimumSize = new Size(900, 640);
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(20, 37, 77);
        _status.ForeColor = Color.White;

        Controls.Add(_web);
        Controls.Add(_status);

        Shown += async (_, _) => await BootAsync();
        FormClosing += (_, _) => CloseLocalServer();
    }

    private async Task BootAsync()
    {
        try
        {
            _root = FindRoot();
            _usersFile = Path.Combine(Path.GetTempPath(), $"rga-desktop-{Guid.NewGuid():N}.json");
            _password = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24))
                .Replace('+', '-').Replace('/', '_').TrimEnd('=');

            // The first instance keeps a stable port so its stored profile survives
            // a restart; a second copy simply takes the next free one.
            Exception? failure = null;
            foreach (var port in CandidatePorts())
            {
                _port = port;
                _listening = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                SetStatus("Starting the local server\u2026");
                StartServer();
                try
                {
                    await _listening.Task.WaitAsync(TimeSpan.FromSeconds(15));
                    await WaitForHealthAsync();
                    failure = null;
                    break;
                }
                catch (Exception ex)
                {
                    failure = ex;
                    Shutdown();
                    lock (_serverLog) _serverLog.Clear();
                }
            }
            if (failure is not null) throw failure;

            _sessionToken = await SignInAsync();

            SetStatus("Loading the interface\u2026");
            await LoadWebViewAsync();
        }
        catch (Exception ex)
        {
            var detail = _serverLog.Length > 0
                ? $"{ex.Message}\n\n--- server output ---\n{_serverLog}"
                : ex.Message;
            MessageBox.Show(this, detail, "Resume Gap Agent could not start",
                MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    private void SetStatus(string text) => _status.Text = text;

    // The exe lives in windows/bin/<config>/<tfm>/, so the repo root is a few levels up.
    private static string FindRoot()
    {
        var overrideRoot = Environment.GetEnvironmentVariable("RGA_ROOT");
        if (!string.IsNullOrWhiteSpace(overrideRoot) && File.Exists(Path.Combine(overrideRoot, "server.mjs")))
            return Path.GetFullPath(overrideRoot);

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 8 && dir is not null; i++, dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "server.mjs")))
                return dir.FullName;

        throw new InvalidOperationException(
            "Could not find server.mjs above the application folder. Set RGA_ROOT to the project directory.");
    }

    private static string FindNode()
    {
        const string exe = "node.exe";
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var entry in path.Split(';', StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(entry.Trim('"'), exe);
            if (File.Exists(candidate)) return candidate;
        }
        var fallback = @"C:\Program Files\nodejs\node.exe";
        return File.Exists(fallback) ? fallback : exe;
    }

    private static IEnumerable<int> CandidatePorts()
    {
        for (var port = 48173; port < 48193; port++)
            if (CanBind(port)) yield return port;
        for (var i = 0; i < 3; i++) yield return FreePort();
    }

    private static bool CanBind(int port)
    {
        try
        {
            var listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
    }

    private static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private void StartServer()
    {
        var info = new ProcessStartInfo(FindNode())
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = _root
        };
        info.ArgumentList.Add("server.mjs");
        // A fresh random password per launch keeps the loopback port private to this window.
        info.Environment["PORT"] = _port.ToString();
        info.Environment["RGA_PASSWORD"] = _password;
        info.Environment["RGA_REQUIRE_AUTH"] = "1";
        info.Environment["RGA_USERS_FILE"] = _usersFile;
        info.Environment["RGA_SIGNUP"] = "closed";

        var server = new Process { StartInfo = info, EnableRaisingEvents = true };
        server.OutputDataReceived += (_, e) => {
            AppendLog(e.Data);
            if (e.Data == $"resume-gap-agent listening on http://127.0.0.1:{_port}") _listening.TrySetResult();
        };
        server.Exited += (_, _) => _listening.TrySetException(new InvalidOperationException(
            $"The desktop server could not start on port {_port}. Check whether Resume Gap Agent is already running."));
        server.ErrorDataReceived += (_, e) => AppendLog(e.Data);
        if (!server.Start()) throw new InvalidOperationException("node.exe did not start.");
        server.BeginOutputReadLine();
        server.BeginErrorReadLine();
        _server = server;
    }

    private void AppendLog(string? line)
    {
        if (string.IsNullOrWhiteSpace(line)) return;
        lock (_serverLog)
        {
            _serverLog.AppendLine(line);
            if (_serverLog.Length > 8000) _serverLog.Remove(0, _serverLog.Length - 8000);
        }
    }

    private async Task WaitForHealthAsync()
    {
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
        var deadline = DateTime.UtcNow.AddSeconds(40);
        var url = $"http://127.0.0.1:{_port}/api/health";
        while (DateTime.UtcNow < deadline)
        {
            if (_server is { HasExited: true })
                throw new InvalidOperationException(
                    $"The bundled server exited with code {_server.ExitCode}. Is port {_port} free?");
            try
            {
                using var res = await http.GetAsync(url);
                if (res.IsSuccessStatusCode) return;
            }
            catch (HttpRequestException) { }
            catch (TaskCanceledException) { }
            await Task.Delay(250);
        }
        throw new TimeoutException("The local server did not answer /api/health in 40 seconds.");
    }

    private async Task<string> SignInAsync()
    {
        using var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false };
        using var http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(10) };
        using var body = new FormUrlEncodedContent(new[]
        {
            new KeyValuePair<string, string>("username", "admin"),
            new KeyValuePair<string, string>("password", _password)
        });
        using var res = await http.PostAsync($"http://127.0.0.1:{_port}/login", body);
        var cookies = res.Headers.TryGetValues("Set-Cookie", out var values) ? values : null;
        foreach (var cookie in cookies ?? Enumerable.Empty<string>())
        {
            var part = cookie.Split(';')[0];
            var index = part.IndexOf('=');
            if (index <= 0) continue;
            if (part[..index] == "rga_session") return part[(index + 1)..];
        }
        throw new InvalidOperationException(
            $"The server did not return a session cookie (HTTP {(int)res.StatusCode}).");
    }

    private async Task LoadWebViewAsync()
    {
        var dataFolder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "ResumeGapAgent", "WebView2");
        var env = await CoreWebView2Environment.CreateAsync(null, dataFolder);
        await _web.EnsureCoreWebView2Async(env);

        var core = _web.CoreWebView2;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.IsZoomControlEnabled = true;

        var cookie = core.CookieManager.CreateCookie("rga_session", _sessionToken, "127.0.0.1", "/");
        core.CookieManager.AddOrUpdateCookie(cookie);

        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            OpenExternally(e.Uri);
        };
        core.NavigationStarting += (_, e) =>
        {
            if (IsAppUrl(e.Uri)) return;
            e.Cancel = true;
            OpenExternally(e.Uri);
        };
        // The page's "Sign out" only makes sense for the browser form. Here the
        // password is per-launch, so land back in the app instead of a dead login.
        core.NavigationCompleted += async (_, e) =>
        {
            if (!e.IsSuccess) return;
            if (!Uri.TryCreate(core.Source, UriKind.Absolute, out var source)) return;
            if (source.Port != _port || source.AbsolutePath != "/login") return;
            try
            {
                _sessionToken = await SignInAsync();
                core.CookieManager.AddOrUpdateCookie(
                    core.CookieManager.CreateCookie("rga_session", _sessionToken, "127.0.0.1", "/"));
                core.Navigate($"http://127.0.0.1:{_port}/");
            }
            catch (Exception ex)
            {
                Debug.WriteLine($"re-sign-in failed: {ex.Message}");
            }
        };

        core.Navigate($"http://127.0.0.1:{_port}/");

        _status.Visible = false;
        _web.Visible = true;
        _web.Focus();
    }

    private bool IsAppUrl(string uri)
    {
        if (!Uri.TryCreate(uri, UriKind.Absolute, out var parsed)) return true; // about:blank, data:
        if (parsed.Scheme is not ("http" or "https")) return true;
        return parsed.Host == "127.0.0.1" && parsed.Port == _port;
    }

    private static void OpenExternally(string uri)
    {
        if (!Uri.TryCreate(uri, UriKind.Absolute, out var parsed)) return;
        if (parsed.Scheme is not ("http" or "https")) return;
        try
        {
            Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true });
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"open externally failed: {ex.Message}");
        }
    }

    private void CloseLocalServer()
    {
        Shutdown();
        if (string.IsNullOrEmpty(_usersFile)) return;
        try { File.Delete(_usersFile); }
        catch (IOException ex) { Debug.WriteLine(ex.Message); }
        catch (UnauthorizedAccessException ex) { Debug.WriteLine(ex.Message); }
    }

    // Only ever stops the node process this window started.
    private void Shutdown()
    {
        var server = _server;
        _server = null;
        if (server is null) return;
        try
        {
            if (!server.HasExited)
            {
                server.Kill(entireProcessTree: true);
                server.WaitForExit(2000);
            }
        }
        catch (Exception ex)
        {
            Debug.WriteLine($"server shutdown failed: {ex.Message}");
        }
        finally
        {
            server.Dispose();
        }
    }
}
