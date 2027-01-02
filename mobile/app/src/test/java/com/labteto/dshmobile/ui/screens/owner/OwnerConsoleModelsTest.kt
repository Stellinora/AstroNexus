package com.labteto.dshmobile.ui.screens.owner

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OwnerConsoleModelsTest {
    private fun json(text: String) = Json.parseToJsonElement(text)

    @Test
    fun parsesDevicesAndDropsMalformedRows() {
        val devices = parseOwnerDevices(json("""
            {
              "ok": true,
              "devices": [
                {"agentId":"laptop","label":"Laptop","kind":"dsh","status":"active","online":true,"version":"0.3.0","dshVersion":"0.3.0-rc.4","rotationRequestedAt":1234,"rotationPending":true,"update":{"supported":"auto","currentVersion":"0.1.2","state":"succeeded","targetVersion":"0.1.3","jobId":"u1"}},
                {"agentId":"","label":"bad"},
                {"label":"missing id"}
              ]
            }
        """.trimIndent()))
        assertEquals(1, devices.size)
        assertEquals("laptop", devices[0].agentId)
        assertEquals("Laptop", devices[0].label)
        assertTrue(devices[0].online)
        assertEquals("0.3.0-rc.4", devices[0].dshVersion)
        assertEquals(1234L, devices[0].rotationRequestedAt)
        assertTrue(devices[0].rotationPending)
        assertEquals("auto", devices[0].update?.supported)
        assertEquals("succeeded", devices[0].update?.state)
        assertEquals("0.1.3", devices[0].update?.targetVersion)
    }

    @Test
    fun parsesTasksSessionsAndDomains() {
        val tasks = parseOwnerTasks(json("""
            {"ok":true,"tasks":[
              {"taskId":"t1","agentId":"laptop","state":"running","objective":"run","projectId":"p1","originSessionId":"s1"}
            ]}
        """.trimIndent()))
        assertEquals("p1", tasks.single().projectId)

        val sessions = parseOwnerSessions(json("""
            {"ok":true,"sessions":[
              {"sessionId":"s1","title":null,"domainId":"d1","archived":false,"live":true,"createdAt":123}
            ]}
        """.trimIndent()))
        assertTrue(sessions.single().live)
        assertNull(sessions.single().title)
        assertEquals(123L, sessions.single().createdAt)

        val domains = parseOwnerDomains(json("""
            {"ok":true,"defaultDomainId":"default","domains":[
              {"id":"default","label":"Default","description":"d","defaultMode":"build","allowedModes":["chat","build"],"archived":false},
              {"id":"code","allowedModes":["chat"]}
            ]}
        """.trimIndent()))
        assertEquals(2, domains.size)
        assertTrue(domains[0].isDefault)
        assertFalse(domains[1].isDefault)
        assertEquals(listOf("chat"), domains[1].allowedModes)
    }

    @Test
    fun `cancel body carries only the task id`() {
        assertEquals("{\"taskId\":\"t1\"}", ownerCancelTaskBody("t1"))
    }
    @Test
    fun `revoke body carries the device and an audit reason`() {
        assertEquals(
            "{\"agentId\":\"laptop\",\"reason\":\"revoked from Android owner console\"}",
            ownerRevokeDeviceBody("laptop"),
        )
    }

    @Test
    fun `archive body confirms the session id`() {
        assertEquals(
            "{\"sessionId\":\"s1\",\"confirm\":\"s1\",\"reason\":\"session archive changed from Android owner console\"}",
            ownerSessionArchiveBody("s1"),
        )
    }

    @Test
    fun `rename body carries the device and the new label`() {
        assertEquals(
            "{\"agentId\":\"laptop\",\"label\":\"Build box\"}",
            ownerRenameDeviceBody("laptop", "Build box"),
        )
    }

    @Test
    fun `rotate body carries only the device id`() {
        assertEquals("{\"agentId\":\"laptop\"}", ownerRotateDeviceBody("laptop"))
    }

    @Test
    fun `export filenames are sanitized and bounded`() {
        assertEquals("session-abc_def.json", ownerExportFileName("abc/def"))
        assertEquals("session-_etc_passwd.json", ownerExportFileName("../etc/passwd"))
        assertTrue(ownerExportFileName("x".repeat(200)).length <= "session-".length + 80 + ".json".length)
        assertEquals("session-session.json", ownerExportFileName("..."))
    }

    @Test
    fun `delete body confirms the session id and carries a reason`() {
        assertEquals(
            "{\"sessionId\":\"s1\",\"confirm\":\"s1\",\"reason\":\"deleted from Android owner console\"}",
            ownerSessionDeleteBody("s1"),
        )
    }

    @Test
    fun `parses update jobs and drops malformed rows`() {
        val jobs = parseOwnerUpdateJobs(json("""
            {"ok":true,"jobs":[
              {"jobId":"u1","agentId":"laptop","targetVersion":"0.1.3","fromVersion":"0.1.2","state":"succeeded","reason":null,"lastResult":"updated","updatedAt":99},
              {"agentId":"missing","targetVersion":"0.1.3","state":"failed"}
            ]}
        """.trimIndent()))
        assertEquals(1, jobs.size)
        assertEquals("u1", jobs[0].jobId)
        assertEquals("0.1.3", jobs[0].targetVersion)
        assertEquals("succeeded", jobs[0].state)
        assertEquals(99L, jobs[0].updatedAt)
    }

    @Test
    fun `parses a task detail response and tolerates a missing task`() {
        val detail = parseOwnerTaskDetail(json("""
            {"ok":true,"task":{
              "taskId":"t1","agentId":"laptop","state":"done","objective":"build the app",
              "projectId":"p1","originSessionId":"s1","origin":"agent","model":"m1","provider":"p1",
              "createdAt":10,"updatedAt":20,"endedAt":30,"outcome":{"kind":"done","summary":"ok"}
            }}
        """.trimIndent()))
        assertTrue(detail != null)
        assertEquals("t1", detail?.taskId)
        assertEquals("done", detail?.state)
        assertEquals("p1", detail?.projectId)
        assertEquals(30L, detail?.endedAt)
        assertTrue(detail?.outcome?.contains("\"kind\":\"done\"") == true)
        assertEquals(null, parseOwnerTaskDetail(json("""{"ok":false,"error":{"message":"missing"}}""")))
    }

    @Test
    fun `parses device delegation routes and drops malformed rows`() {
        val routes = parseOwnerDeviceRoutes(json("""
            {"ok":true,"routes":[
              {"agentId":"laptop","label":"Laptop","primary":true,"enabled":true,"enablement":"enabled","providerName":"device","toolName":"device_delegate","requires":["fs.read"],"online":true,"advertised":true},
              {"agentId":"","enabled":true},
              {"label":"missing id"}
            ]}
        """.trimIndent()))
        assertEquals(1, routes.size)
        assertEquals("laptop", routes[0].agentId)
        assertTrue(routes[0].primary)
        assertTrue(routes[0].enabled)
        assertEquals("enabled", routes[0].enablement)
        assertEquals("device", routes[0].providerName)
        assertEquals("device_delegate", routes[0].toolName)
        assertEquals(listOf("fs.read"), routes[0].requires)
        assertTrue(routes[0].online)
        assertTrue(routes[0].advertised)
    }

    @Test
    fun `route bodies carry the device and the requested change`() {
        assertEquals(
            "{\"agentId\":\"laptop\",\"enabled\":true}",
            ownerDeviceRouteEnableBody("laptop", true),
        )
        assertEquals(
            "{\"agentId\":\"laptop\",\"primary\":true}",
            ownerDeviceRoutePrimaryBody("laptop"),
        )
        assertEquals(
            "{\"agentId\":\"laptop\",\"clear\":true}",
            ownerDeviceRouteClearBody("laptop"),
        )
    }

}
