<script setup lang="ts">
// TODO workspace picker instead of overzealously always creating a workspace
const { id } = await $fetch("/api/workspaces", { method: "POST" });
await navigateTo(`/workspaces/${id}`);
</script>

<template>Redirecting...</template>
