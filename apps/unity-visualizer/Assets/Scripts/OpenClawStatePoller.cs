using System.Collections;
using UnityEngine;
using UnityEngine.Networking;

public class OpenClawStatePoller : MonoBehaviour
{
    [SerializeField] private string backendBaseUrl = "http://127.0.0.1:8787";
    [SerializeField] private string taskId = "";
    [SerializeField] private Animator characterAnimator;
    [SerializeField] private float intervalSeconds = 1.0f;

    private void OnEnable()
    {
        StartCoroutine(PollLoop());
    }

    private IEnumerator PollLoop()
    {
        while (enabled)
        {
            if (!string.IsNullOrEmpty(taskId.Trim()))
            {
                yield return FetchState();
            }
            yield return new WaitForSeconds(intervalSeconds);
        }
    }

    private IEnumerator FetchState()
    {
        var url = $"{backendBaseUrl}/api/unity/state/{taskId}";
        var request = UnityWebRequest.Get(url);
        yield return request.SendWebRequest();

        if (request.result != UnityWebRequest.Result.Success)
        {
            Debug.LogWarning($"OpenClaw state poll failed: {request.error}");
            request.Dispose();
            yield break;
        }

        var state = JsonUtility.FromJson<OpenClawUnityState>(request.downloadHandler.text);
        request.Dispose();
        if (characterAnimator != null && state != null)
        {
            characterAnimator.SetTrigger(state.character_state);
        }
    }
}

[System.Serializable]
public class OpenClawUnityState
{
    public string task_id;
    public string task_status;
    public string character_state;
    public string last_action;
}
