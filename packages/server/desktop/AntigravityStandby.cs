using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;

public static class AntigravityStandby
{
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int command);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();

    private const int RestoreWindow = 9;

    [STAThread]
    public static void Main()
    {
        try
        {
            var executable = ReadInput();
            var workspacePath = ReadInput();
            var prompt = ReadInput();
            var knownProject = ReadInput();
            var confirmWorkspace = ReadInput() == "yes";
            Console.WriteLine(Prepare(executable, workspacePath, prompt, knownProject, confirmWorkspace));
        }
        catch (Exception)
        {
            Console.WriteLine("unavailable");
        }
    }

    private static string ReadInput()
    {
        return Encoding.UTF8.GetString(Convert.FromBase64String(Console.ReadLine()));
    }

    private static string Prepare(string executable, string workspacePath, string prompt, string knownProject, bool confirmWorkspace)
    {
        AutomationElement window = FindMainWindow(executable);
        if (window == null)
        {
            Process.Start(new ProcessStartInfo(executable) { WorkingDirectory = workspacePath });
            window = WaitFor(() => FindMainWindow(executable), 12000);
        }
        if (window == null) return "window";

        var handle = new IntPtr(window.Current.NativeWindowHandle);
        if (IsIconic(handle)) ShowWindow(handle, RestoreWindow);
        SetForegroundWindow(handle);

        var input = WaitFor(() => Input(window), 2200);
        if (input == null) return "input";
        var draft = EditableValue(input);
        if (draft == null) return "input";
        var draftText = draft.Current.Value;
        if (!String.IsNullOrWhiteSpace(draftText))
        {
            if (knownProject.Length > 0 && CurrentProjectId(window) == knownProject &&
                NormaliseText(draftText) == NormaliseText(prompt))
                return "prefilled " + knownProject;
            return "draft";
        }

        if (ProjectSelector(window) == null)
        {
            if (!Invoke(Find(window, ControlType.Hyperlink, "New Conversation"))) return "input";
            if (WaitFor(() => ProjectSelector(window), 2500) == null) return "project";
        }

        var localSelector = Find(window, ControlType.Button, "Where the agent runs, current: This Computer");
        if (localSelector == null) return "project_local";
        var workspaceResult = SelectWorkspace(window, workspacePath, knownProject, confirmWorkspace);
        if (workspaceResult != null) return workspaceResult;
        var projectId = CurrentProjectId(window);
        if (projectId == null) return "project_unverified";

        input = WaitFor(() => Input(window), 2400);
        draft = EditableValue(input);
        if (draft == null || CurrentProjectId(window) != projectId ||
            Find(window, ControlType.Button, "Where the agent runs, current: This Computer") == null)
            return "input " + projectId;
        if (!String.IsNullOrWhiteSpace(draft.Current.Value)) return "draft " + projectId;

        try { draft.SetValue(prompt); } catch (InvalidOperationException) { }
        Func<AutomationElement> verifiedDraft = () =>
        {
            var composer = Input(window);
            var current = EditableValue(composer);
            return current != null && CurrentProjectId(window) == projectId &&
                NormaliseText(current.Current.Value) == NormaliseText(prompt)
                ? composer : null;
        };
        var verified = WaitFor(verifiedDraft, 450);
        if (verified == null)
        {
            try { verified = PasteDraft(window, handle, input, projectId, prompt, verifiedDraft); }
            catch (ExternalException) { }
            catch (InvalidOperationException) { }
        }
        if (verified == null) return "input " + projectId;
        try { verified.SetFocus(); } catch (InvalidOperationException) { }
        return "prefilled " + projectId;
    }

    private static string SelectWorkspace(AutomationElement window, string workspacePath, string knownProject, bool confirmWorkspace)
    {
        var currentProject = CurrentProjectId(window);
        if (currentProject != null && (confirmWorkspace || currentProject == knownProject))
            return CloseProjectMenu(window) ? null : "project_select";
        if (confirmWorkspace) return "project_unverified";

        if (!OpenMenu(ProjectSelector(window))) return "project_select";
        var menu = WaitFor(() => Find(window, ControlType.Menu, "Select project, current: ", true), 1800);
        if (menu == null) return "project_menu";
        string expectedName = new DirectoryInfo(workspacePath).Name;

        // Use a folder shown by the app as evidence for an existing project. A title can be shared by two folders.
        AutomationElement sameName = null;
        foreach (AutomationElement option in menu.FindAll(TreeScope.Descendants, Kind(ControlType.MenuItem)))
        {
            if (HasFolder(option, workspacePath))
                return Invoke(option) && WaitFor(() => SelectedProject(window), 2200) != null ? null : "project";
            if (option.Current.Name == expectedName || option.Current.Name == expectedName + " Project Settings")
            {
                if (sameName != null)
                {
                    CloseProjectMenu(window);
                    return "project_unverified";
                }
                sameName = option;
            }
        }
        if (sameName != null)
        {
            if (knownProject.Length == 0 || !Invoke(sameName))
            {
                CloseProjectMenu(window);
                return "project_unverified";
            }
            return WaitFor(() => CurrentProjectId(window) == knownProject ? SelectedProject(window) : null, 2400) != null
                ? null : "project_unverified";
        }

        if (!Invoke(Find(menu, ControlType.MenuItem, "New Project"))) return "project_new";
        var createDialog = WaitFor(() => Find(window, ControlType.Window, "Create Project"), 1800);
        if (createDialog == null || !Invoke(Find(createDialog, ControlType.Button, "Add Folder"))) return "project_folder";

        var folderDialog = WaitFor(() => FindFolderDialog(window.Current.ProcessId), 4200);
        if (folderDialog == null) return "project_picker";
        var folderField = FindById(folderDialog, ControlType.Edit, "1152");
        var folderValue = EditableValue(folderField);
        if (folderValue == null) return "project_path";
        folderValue.SetValue(workspacePath);
        if (!SameFolder(folderValue.Current.Value, workspacePath) ||
            !Invoke(FindById(folderDialog, ControlType.Button, "1"))) return "project_path";

        var create = WaitFor(() =>
        {
            var dialog = Find(window, ControlType.Window, "Create Project");
            // The picker had the full folder path. This step shows the selected folder's name.
            if (dialog == null || (Find(dialog, ControlType.Text, expectedName + "/") == null &&
                !HasFolder(dialog, workspacePath))) return null;
            return Find(dialog, ControlType.Button, "Next") ?? Find(dialog, ControlType.Button, "Create") ??
                Find(dialog, ControlType.Button, "Create Project");
        }, 2800);
        if (create != null && !Invoke(create)) return "project_confirm";

        return WaitFor(() => Find(window, ControlType.Button, "Select project, current: " + expectedName), 3000) != null
            ? null : "project_confirm";
    }

    private static AutomationElement FindMainWindow(string executable)
    {
        AutomationElement match = null;
        foreach (var process in Process.GetProcessesByName("Antigravity"))
        {
            using (process)
            {
                try
                {
                    var handle = process.MainWindowHandle;
                    if (handle == IntPtr.Zero ||
                        !String.Equals(process.MainModule.FileName, executable, StringComparison.OrdinalIgnoreCase))
                        continue;
                    var candidate = AutomationElement.FromHandle(handle);
                    if (candidate.Current.Name == "Open workspace") continue;
                    if (match != null) return null;
                    match = candidate;
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }
        }
        return match;
    }

    private static AutomationElement FindFolderDialog(int processId)
    {
        return AutomationElement.RootElement.FindFirst(TreeScope.Children, new AndCondition(
            Kind(ControlType.Window),
            new PropertyCondition(AutomationElement.ProcessIdProperty, processId),
            new PropertyCondition(AutomationElement.ClassNameProperty, "#32770"),
            new PropertyCondition(AutomationElement.NameProperty, "Open workspace")));
    }

    private static AutomationElement Input(AutomationElement window)
    {
        return Find(window, ControlType.ComboBox, "Message input") ?? Find(window, ControlType.Edit, "Message input");
    }

    private static AutomationElement ProjectSelector(AutomationElement window)
    {
        return Find(window, ControlType.Button, "Select project, current: ", true);
    }

    private static AutomationElement SelectedProject(AutomationElement window)
    {
        var selector = ProjectSelector(window);
        return selector != null && selector.Current.Name != "Select project, current: No Project" ? selector : null;
    }

    private static string CurrentProjectId(AutomationElement window)
    {
        var document = Find(window, ControlType.Document, "Antigravity");
        object pattern;
        Uri location;
        if (document == null || !document.TryGetCurrentPattern(ValuePattern.Pattern, out pattern) ||
            !Uri.TryCreate(((ValuePattern)pattern).Current.Value, UriKind.Absolute, out location) ||
            !location.IsLoopback) return null;

        foreach (var field in location.Query.TrimStart('?').Split('&'))
        {
            Guid project;
            if (field.StartsWith("project=", StringComparison.Ordinal) && Guid.TryParse(field.Substring(8), out project))
                return project.ToString("D");
        }
        return null;
    }

    private static Condition Kind(ControlType type)
    {
        return new PropertyCondition(AutomationElement.ControlTypeProperty, type);
    }

    private static AutomationElement Find(AutomationElement parent, ControlType type, string name, bool prefix = false)
    {
        return FindUnique(parent, prefix ? Kind(type) :
            new AndCondition(Kind(type), new PropertyCondition(AutomationElement.NameProperty, name)),
            prefix ? name : null);
    }

    private static AutomationElement FindById(AutomationElement parent, ControlType type, string id)
    {
        return FindUnique(parent, new AndCondition(Kind(type),
            new PropertyCondition(AutomationElement.AutomationIdProperty, id)), null);
    }

    private static AutomationElement FindUnique(AutomationElement parent, Condition condition, string prefix)
    {
        AutomationElement match = null;
        foreach (AutomationElement element in parent.FindAll(TreeScope.Descendants, condition))
        {
            var current = element.Current;
            if (current.IsOffscreen || !current.IsEnabled ||
                (prefix != null && !current.Name.StartsWith(prefix, StringComparison.Ordinal))) continue;
            if (match != null) return null;
            match = element;
        }
        return match;
    }

    private static bool Invoke(AutomationElement element)
    {
        object pattern;
        if (element == null || !element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return false;
        ((InvokePattern)pattern).Invoke();
        return true;
    }

    private static bool OpenMenu(AutomationElement element)
    {
        if (element == null) return false;
        object pattern;
        if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
        {
            var menu = (ExpandCollapsePattern)pattern;
            if (menu.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) menu.Expand();
            return true;
        }
        return Invoke(element);
    }

    private static bool CloseProjectMenu(AutomationElement window)
    {
        if (Find(window, ControlType.Menu, "Select project, current: ", true) == null) return true;
        var selector = ProjectSelector(window);
        object pattern;
        if (selector != null && selector.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern))
        {
            var menu = (ExpandCollapsePattern)pattern;
            if (menu.Current.ExpandCollapseState == ExpandCollapseState.Expanded) menu.Collapse();
        }
        else if (!Invoke(selector)) return false;
        return WaitFor(() => Find(window, ControlType.Menu, "Select project, current: ", true) == null ? window : null, 1200) != null;
    }

    private static AutomationElement PasteDraft(AutomationElement window, IntPtr handle, AutomationElement input,
        string projectId, string prompt, Func<AutomationElement> verifiedDraft)
    {
        SetForegroundWindow(handle);
        input.SetFocus();
        Thread.Sleep(100);
        var current = EditableValue(input);
        if (GetForegroundWindow() != handle || !Automation.Compare(AutomationElement.FocusedElement, input) ||
            CurrentProjectId(window) != projectId || current == null || !String.IsNullOrWhiteSpace(current.Current.Value))
            return null;

        var previous = Clipboard.GetDataObject();
        Clipboard.SetText(prompt);
        uint clipboardSequence = GetClipboardSequenceNumber();
        try
        {
            if (GetForegroundWindow() != handle || !Automation.Compare(AutomationElement.FocusedElement, input) ||
                GetClipboardSequenceNumber() != clipboardSequence) return null;
            SendKeys.SendWait("^v");
            return WaitFor(verifiedDraft, 1600);
        }
        finally
        {
            if (GetClipboardSequenceNumber() == clipboardSequence)
            {
                try
                {
                    if (previous != null) Clipboard.SetDataObject(previous, true);
                    else Clipboard.Clear();
                }
                catch (ExternalException) { }
            }
        }
    }

    private static ValuePattern EditableValue(AutomationElement element)
    {
        object pattern;
        if (element == null || !element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return null;
        var value = (ValuePattern)pattern;
        return value.Current.IsReadOnly ? null : value;
    }

    private static bool HasFolder(AutomationElement element, string workspacePath)
    {
        if (ElementShowsFolder(element, workspacePath)) return true;
        foreach (AutomationElement item in element.FindAll(TreeScope.Descendants, Condition.TrueCondition))
        {
            if (!item.Current.IsOffscreen && ElementShowsFolder(item, workspacePath)) return true;
        }
        return false;
    }

    private static bool ElementShowsFolder(AutomationElement element, string workspacePath)
    {
        return SameFolder(element.Current.Name, workspacePath) || SameFolder(element.Current.HelpText, workspacePath);
    }

    private static bool SameFolder(string value, string workspacePath)
    {
        if (String.IsNullOrWhiteSpace(value)) return false;
        return String.Equals(value.Trim().TrimEnd('\\', '/').Replace('/', '\\'),
            workspacePath.TrimEnd('\\', '/').Replace('/', '\\'), StringComparison.OrdinalIgnoreCase);
    }

    private static string NormaliseText(string value)
    {
        return (value ?? "").Replace("\r\n", "\n").TrimEnd();
    }

    private static AutomationElement WaitFor(Func<AutomationElement> find, int timeoutMs)
    {
        var clock = Stopwatch.StartNew();
        do
        {
            try
            {
                var element = find();
                if (element != null) return element;
            }
            catch (ElementNotAvailableException) { }
            Thread.Sleep(120);
        } while (clock.ElapsedMilliseconds < timeoutMs);
        return null;
    }
}
