#!/usr/bin/env python3
"""Deterministic, bilingual (FR/EN) dataset generator for the local router.

Each row is a full chat in the exact format the app sends to the embedded model:
  system    = router prompt (tools offered this turn + the user's agents + context)
  user      = the user's message
  assistant = ONE compact routing JSON object (answer | tool | agent | escalate)

The test split is held out: about 1 slot value in 5 (file names, topics, cities, agents...) only
appears in test rows, so the score measures generalization, not memorization.

Usage:  python generate_dataset.py --seed 7 --train 6000 --test 600 --out data
Stdlib only.
"""
from __future__ import annotations

import argparse
import hashlib
import random
import re
import unicodedata
from pathlib import Path

from common import DATA_DIR, dumps, load_export, parse_routing, router_prompt, write_jsonl

# ---------------------------------------------------------------- slot values (fr, en)

FILES_TEXT = ["notes.txt", "courses.md", "todo.md", "idees.txt", "journal.md", "recette.md", "menu.md",
              "voyage.md", "contacts.csv", "budget.csv", "lettre.txt", "brouillon.md", "liste.txt",
              "readme.md", "planning.txt", "citations.txt", "poeme.md", "reunion.md", "jardin.md", "films.txt"]
FILES_OFFICE = ["rapport.docx", "cv.pdf", "budget.xlsx", "facture.pdf", "contrat.docx", "planning.xlsx",
                "presentation.pptx", "devis.pdf", "compte-rendu.docx", "inventaire.xlsx", "guide.pdf", "notes.docx"]
FILES_AUDIO = ["memo.mp3", "reunion.m4a", "interview.wav", "message.ogg", "cours.mp3", "podcast.mp3", "note-vocale.m4a"]
FOLDERS = ["docs", "images", "projets", "factures", "photos", "notes", "travail", "ecole"]
WORDS = ["facture", "rendez-vous", "mot de passe", "budget", "Paul", "anniversaire", "adresse", "TODO", "devis", "recette"]
CITIES = ["Lyon", "Paris", "Marseille", "Lille", "Bordeaux", "Nantes", "Toulouse", "Bruxelles", "Genève",
          "Montréal", "London", "New York", "Berlin", "Madrid", "Rome", "Tokyo", "Nice", "Rennes", "Strasbourg", "Lausanne"]
TOPICS = [
    ("les nouvelles aides pour les panneaux solaires", "new subsidies for solar panels"),
    ("le prix de l'iPhone 17", "the price of the iPhone 17"),
    ("les horaires de la piscine de {city}", "opening hours of the swimming pool in {city}"),
    ("les résultats du match d'hier", "last night's match results"),
    ("les meilleures randonnées autour de {city}", "the best hikes around {city}"),
    ("le cours du bitcoin", "the bitcoin price"),
    ("les dernières nouvelles sur l'IA", "the latest AI news"),
    ("les films au cinéma cette semaine", "movies in theaters this week"),
    ("une recette de lasagnes végétariennes", "a vegetarian lasagna recipe"),
    ("les grèves de train prévues", "planned train strikes"),
    ("le prix du gazole aujourd'hui", "today's diesel price"),
    ("les marchés de Noël à {city}", "Christmas markets in {city}"),
    ("les meilleurs vélos électriques pas chers", "the best cheap e-bikes"),
    ("les jours fériés en 2027", "public holidays in 2027"),
    ("les concerts à {city} ce week-end", "concerts in {city} this weekend"),
]
URLS = ["https://example.com/article", "https://www.wikipedia.org/wiki/Compost", "https://blog.exemple.fr/recette",
        "https://news.ycombinator.com", "https://www.service-public.fr", "https://docs.python.org/3/",
        "https://www.lemonde.fr", "https://github.com/lanoixdesign/autonomous-agent", "https://www.meteo-france.com",
        "https://www.bbc.com/news"]
MEMORY_FACTS = [
    ("je suis allergique aux noix", "I am allergic to nuts", "allergique aux noix", "allergic to nuts"),
    ("mon fils s'appelle Léo", "my son is called Leo", "fils Léo", "son Leo"),
    ("je préfère les réponses courtes", "I prefer short answers", "réponses courtes", "short answers"),
    ("mon anniversaire est le 12 mars", "my birthday is on March 12", "anniversaire", "birthday"),
    ("je travaille de nuit le mardi", "I work night shifts on Tuesdays", "travail de nuit", "night shifts"),
    ("ma voiture est une Clio grise", "my car is a grey Clio", "voiture", "car"),
    ("je suis végétarien", "I am vegetarian", "végétarien", "vegetarian"),
    ("mon médecin est le docteur Martin", "my doctor is Dr Martin", "médecin", "doctor"),
    ("j'habite à Rennes", "I live in Rennes", "ville", "city"),
    ("je fais du yoga le jeudi", "I do yoga on Thursdays", "yoga", "yoga"),
]
TASKS = [
    ("appeler le plombier", "call the plumber"), ("payer la facture d'électricité", "pay the electricity bill"),
    ("acheter un cadeau pour Emma", "buy a present for Emma"), ("réserver le restaurant samedi", "book the restaurant for Saturday"),
    ("envoyer le dossier à la banque", "send the file to the bank"), ("prendre rendez-vous chez le dentiste", "book a dentist appointment"),
    ("rendre les livres à la bibliothèque", "return the library books"), ("réviser le chapitre 3", "revise chapter 3"),
    ("faire la vidange de la voiture", "get the car oil changed"), ("arroser les plantes", "water the plants"),
]
ITEMS = [
    ("lait", "milk"), ("œufs", "eggs"), ("pain", "bread"), ("pommes", "apples"), ("riz", "rice"),
    ("café", "coffee"), ("tomates", "tomatoes"), ("fromage", "cheese"), ("pâtes", "pasta"), ("yaourts", "yogurts"),
    ("carottes", "carrots"), ("beurre", "butter"), ("chocolat", "chocolate"), ("savon", "soap"), ("oignons", "onions"),
]
IMAGES = [
    ("un chat qui lit un livre", "a cat reading a book", "chat-livre"), ("un coucher de soleil sur la mer", "a sunset over the sea", "coucher-soleil"),
    ("un logo pour une boulangerie", "a logo for a bakery", "logo-boulangerie"), ("une forêt sous la neige", "a snowy forest", "foret-neige"),
    ("un robot qui jardine", "a robot gardening", "robot-jardin"), ("une affiche pour une fête de quartier", "a poster for a street party", "affiche-fete"),
    ("un dragon gentil pour un enfant", "a friendly dragon for a child", "dragon"), ("une maison en bois dans la montagne", "a wooden house in the mountains", "maison-montagne"),
    ("un portrait de chien façon aquarelle", "a watercolor dog portrait", "chien-aquarelle"), ("une carte d'anniversaire avec des ballons", "a birthday card with balloons", "carte-anniversaire"),
]
AGENTS = [
    {"name": "Chercheur", "role": "Fait des recherches sur le web et résume les sources.", "en_name": "Researcher",
     "en_role": "Researches the web and summarizes sources.", "jobs": [("trouver 3 articles récents sur {topic}", "find 3 recent articles about {topic_en}")]},
    {"name": "Rédactrice", "role": "Écrit et corrige des textes, mails et lettres.", "en_name": "Writer",
     "en_role": "Writes and proofreads texts, emails and letters.", "jobs": [("écrire une lettre de motivation pour un poste de vendeur", "write a cover letter for a sales job"), ("corriger mon mail au propriétaire", "proofread my email to the landlord")]},
    {"name": "Comptable", "role": "Aide à faire un budget et suivre les dépenses.", "en_name": "Accountant",
     "en_role": "Helps with budgets and expense tracking.", "jobs": [("préparer mon budget du mois", "prepare my monthly budget"), ("analyser mes dépenses de novembre", "analyze my November expenses")]},
    {"name": "Coach", "role": "Prépare des programmes de sport et de bien-être.", "en_name": "Coach",
     "en_role": "Builds workout and wellbeing plans.", "jobs": [("me faire un programme de course pour débutant", "make me a beginner running plan")]},
    {"name": "Traductrice", "role": "Traduit des textes entre le français et l'anglais.", "en_name": "Translator",
     "en_role": "Translates texts between French and English.", "jobs": [("traduire mon CV en anglais", "translate my CV into French")]},
    {"name": "Cuisinier", "role": "Propose des menus et des recettes simples.", "en_name": "Chef",
     "en_role": "Suggests menus and simple recipes.", "jobs": [("préparer les menus de la semaine", "plan this week's meals")]},
    {"name": "Prof", "role": "Explique les devoirs et fait réviser.", "en_name": "Tutor",
     "en_role": "Explains homework and helps revise.", "jobs": [("m'aider à réviser les fractions", "help me revise fractions")]},
]
WORKSPACES = ["/Users/marie/AutonomousAgent/workspace", "C:\\Users\\Jo\\AutonomousAgent\\workspace", "/home/sam/AutonomousAgent/workspace",
              "C:\\Users\\Léa\\Documents\\Mon espace", "/Users/paul/Projets"]
FACTS = [
    ("Quelle est la capitale du Japon ?", "What is the capital of Japan?", "La capitale du Japon, c'est Tokyo.", "The capital of Japan is Tokyo."),
    ("Combien de jours dans une semaine ?", "How many days are there in a week?", "Il y a 7 jours dans une semaine.", "There are 7 days in a week."),
    ("Combien font 12 fois 8 ?", "What is 12 times 8?", "12 fois 8, ça fait 96.", "12 times 8 is 96."),
    ("C'est quoi un fichier PDF ?", "What is a PDF file?", "Un PDF est un document qui garde la même mise en page sur tous les appareils.", "A PDF is a document that keeps the same layout on every device."),
    ("Qui a écrit Les Misérables ?", "Who wrote Les Misérables?", "Les Misérables a été écrit par Victor Hugo.", "Les Misérables was written by Victor Hugo."),
    ("Combien de minutes dans une heure ?", "How many minutes are in an hour?", "Il y a 60 minutes dans une heure.", "There are 60 minutes in an hour."),
    ("Quelle est la capitale de l'Italie ?", "What is the capital of Italy?", "La capitale de l'Italie, c'est Rome.", "The capital of Italy is Rome."),
    ("C'est quoi une IA ?", "What is an AI?", "Une IA est un programme qui apprend à partir d'exemples pour t'aider à faire des tâches.", "An AI is a program that learns from examples to help with tasks."),
    ("Combien font 15 + 27 ?", "What is 15 + 27?", "15 + 27, ça fait 42.", "15 + 27 is 42."),
    ("À quelle température l'eau bout-elle ?", "At what temperature does water boil?", "L'eau bout à 100 °C au niveau de la mer.", "Water boils at 100 °C at sea level."),
]


def slug(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:40] or "fichier"


def held_out(value) -> bool:
    """About 1 value in 5 is reserved for the test split (stable across runs and machines)."""
    return int(hashlib.sha256(repr(value).encode()).hexdigest(), 16) % 5 == 0


def pick(rng: random.Random, values: list, split: str):
    pool = [v for v in values if held_out(v) == (split == "test")] or values
    return rng.choice(pool)


# ---------------------------------------------------------------- intents
# Each intent returns (user_text, target, needed_tool | None, wants_agent | None)

def i_greet(rng, L, split):
    fr = ["Salut !", "Bonjour", "Coucou", "Hello !", "Bonsoir", "Salut, ça va ?", "Bonjour, comment tu vas ?", "Hey"]
    en = ["Hi!", "Hello", "Hey there", "Good morning", "Good evening", "Hi, how are you?", "Hello, how's it going?", "Hey"]
    a_fr = ["Salut ! Je suis là pour t'aider. Qu'est-ce que tu veux faire ?", "Bonjour ! Comment je peux t'aider aujourd'hui ?",
            "Coucou ! Je vais bien, merci. Dis-moi ce dont tu as besoin."]
    a_en = ["Hi! I'm here to help. What would you like to do?", "Hello! How can I help you today?", "Hey! I'm doing well, thanks. Tell me what you need."]
    return (rng.choice(fr), {"route": "answer", "answer": rng.choice(a_fr)}) if L == "fr" else (rng.choice(en), {"route": "answer", "answer": rng.choice(a_en)})


def i_thanks(rng, L, split):
    if L == "fr":
        return rng.choice(["Merci !", "Merci beaucoup", "Super, merci", "Top, merci pour ton aide", "Parfait, merci !"]), \
            {"route": "answer", "answer": rng.choice(["Avec plaisir ! Si tu as besoin d'autre chose, je suis là.", "De rien ! N'hésite pas si tu as une autre question."])}
    return rng.choice(["Thanks!", "Thank you so much", "Great, thanks", "Perfect, thank you!", "Cheers"]), \
        {"route": "answer", "answer": rng.choice(["You're welcome! I'm here if you need anything else.", "Happy to help! Just ask if you have another question."])}


def i_bye(rng, L, split):
    if L == "fr":
        return rng.choice(["Bonne nuit", "À plus tard", "Au revoir !", "Bonne soirée"]), {"route": "answer", "answer": "À bientôt ! Passe une bonne journée."}
    return rng.choice(["Good night", "See you later", "Bye!", "Have a nice evening"]), {"route": "answer", "answer": "See you soon! Have a great day."}


def i_capabilities(rng, L, split):
    if L == "fr":
        return rng.choice(["Qu'est-ce que tu sais faire ?", "Tu peux faire quoi ?", "Comment tu peux m'aider ?"]), \
            {"route": "answer", "answer": "Je peux lire et créer des fichiers, chercher sur le web, retenir des choses pour toi et créer des documents. Dis-moi simplement ce que tu veux faire !"}
    return rng.choice(["What can you do?", "How can you help me?", "What are you able to do?"]), \
        {"route": "answer", "answer": "I can read and create files, search the web, remember things for you and create documents. Just tell me what you want to do!"}


def i_fact(rng, L, split):
    q_fr, q_en, a_fr, a_en = pick(rng, FACTS, split)
    return (q_fr, {"route": "answer", "answer": a_fr}) if L == "fr" else (q_en, {"route": "answer", "answer": a_en})


def tool(name, args):
    return {"route": "tool", "tool": name, "arguments": args}


def i_read_file(rng, L, split):
    f = pick(rng, FILES_TEXT, split)
    t = rng.choice(["Lis le fichier {f}", "Ouvre {f}", "Montre-moi ce qu'il y a dans {f}", "Tu peux lire {f} ?", "Qu'est-ce qui est écrit dans {f} ?"]
                   if L == "fr" else ["Read the file {f}", "Open {f}", "Show me what's in {f}", "Can you read {f}?", "What does {f} say?"])
    return t.format(f=f), tool("read_file", {"path": f})


def i_office_read(rng, L, split):
    f = pick(rng, FILES_OFFICE, split)
    t = rng.choice(["Résume le document {f}", "Lis {f} et dis-moi l'essentiel", "Qu'est-ce qu'il y a dans {f} ?", "Ouvre {f}"]
                   if L == "fr" else ["Summarize the document {f}", "Read {f} and tell me the key points", "What's inside {f}?", "Open {f}"])
    return t.format(f=f), tool("office_read", {"path": f})


def i_list_files(rng, L, split):
    if rng.random() < 0.5:
        return rng.choice(["Quels fichiers j'ai ?", "Montre-moi mes fichiers", "Liste mes fichiers"] if L == "fr"
                          else ["What files do I have?", "Show me my files", "List my files"]), tool("list_files", {})
    d = pick(rng, FOLDERS, split)
    return (f"Qu'est-ce qu'il y a dans le dossier {d} ?" if L == "fr" else f"What's in the {d} folder?"), tool("list_files", {"path": d})


def i_search_files(rng, L, split):
    w = pick(rng, WORDS, split)
    return (rng.choice(["Cherche « {w} » dans mes fichiers", "Dans quel fichier j'ai parlé de {w} ?", "Trouve le mot {w} dans mes documents"]) if L == "fr"
            else rng.choice(["Search my files for \"{w}\"", "Which file mentions {w}?", "Find the word {w} in my documents"])).format(w=w), \
        tool("search_files", {"query": w})


def i_write_file(rng, L, split):
    items = rng.sample([pick(rng, ITEMS, split)] + rng.sample(ITEMS, 4), 3)
    items = list(dict.fromkeys(items))
    k = 0 if L == "fr" else 1
    names = [it[k] for it in items]
    if L == "fr":
        fname = rng.choice(["courses.md", "liste-courses.md", "a-acheter.md"])
        text = rng.choice(["Crée un fichier {f} avec {x}", "Fais-moi une liste de courses : {x}", "Note dans un fichier : {x}"])
        title = "# Liste de courses"
    else:
        fname = rng.choice(["groceries.md", "shopping-list.md", "to-buy.md"])
        text = rng.choice(["Create a file {f} with {x}", "Make me a shopping list: {x}", "Write down in a file: {x}"])
        title = "# Shopping list"
    joined = ", ".join(names[:-1]) + (" et " if L == "fr" else " and ") + names[-1]
    if "{f}" not in text:
        fname = "courses.md" if L == "fr" else "shopping-list.md"
    content = title + "\n\n" + "\n".join(f"- {n}" for n in names) + "\n"
    return text.format(f=fname, x=joined), tool("write_file", {"path": fname, "content": content})


def i_web_search(rng, L, split):
    city = pick(rng, CITIES, split)
    if rng.random() < 0.35:
        day = rng.choice([("aujourd'hui", "today"), ("demain", "tomorrow"), ("ce week-end", "this weekend")])
        if L == "fr":
            return rng.choice(["Quel temps fait-il à {c} {d} ?", "Il va pleuvoir à {c} {d} ?", "Météo {c} {d}"]).format(c=city, d=day[0]), \
                tool("web_search", {"query": f"météo {city} {day[0]}"})
        return rng.choice(["What's the weather in {c} {d}?", "Will it rain in {c} {d}?", "Weather {c} {d}"]).format(c=city, d=day[1]), \
            tool("web_search", {"query": f"weather {city} {day[1]}"})
    fr, en = pick(rng, TOPICS, split)
    fr, en = fr.format(city=city), en.format(city=city)
    if L == "fr":
        return rng.choice(["Cherche sur internet {t}", "Trouve-moi {t}", "Tu peux chercher {t} ?", "Je voudrais savoir {t}"]).format(t=fr), tool("web_search", {"query": fr})
    return rng.choice(["Search the web for {t}", "Find me {t}", "Can you look up {t}?", "I'd like to know {t}"]).format(t=en), tool("web_search", {"query": en})


def i_web_fetch(rng, L, split):
    u = pick(rng, URLS, split)
    return (rng.choice(["Lis cette page : {u}", "Résume-moi {u}", "Qu'est-ce que dit {u} ?"]) if L == "fr"
            else rng.choice(["Read this page: {u}", "Summarize {u} for me", "What does {u} say?"])).format(u=u), tool("web_fetch", {"url": u})


def i_browser(rng, L, split):
    u = pick(rng, URLS, split)
    return (rng.choice(["Ouvre le site {u} dans le navigateur", "Va sur {u} avec le navigateur"]) if L == "fr"
            else rng.choice(["Open {u} in the browser", "Go to {u} with the browser"])).format(u=u), tool("browser_navigate", {"url": u})


def i_memory_write(rng, L, split):
    f = pick(rng, MEMORY_FACTS, split)
    if L == "fr":
        return rng.choice(["Retiens que {x}", "Souviens-toi que {x}", "Note dans ta mémoire : {x}"]).format(x=f[0]), tool("memory_write", {"text": f[0][0].upper() + f[0][1:] + "."})
    return rng.choice(["Remember that {x}", "Please remember: {x}", "Save to your memory that {x}"]).format(x=f[1]), tool("memory_write", {"text": f[1][0].upper() + f[1][1:] + "."})


def i_memory_recall(rng, L, split):
    f = pick(rng, MEMORY_FACTS, split)
    if L == "fr":
        return rng.choice(["Tu te souviens de ce que je t'ai dit sur : {q} ?", "Qu'est-ce que tu sais sur moi à propos de : {q} ?"]).format(q=f[2]), tool("memory_recall", {"query": f[2]})
    return rng.choice(["Do you remember what I told you about: {q}?", "What do you know about me regarding: {q}?"]).format(q=f[3]), tool("memory_recall", {"query": f[3]})


def i_memory_forget(rng, L, split):
    f = pick(rng, MEMORY_FACTS, split)
    return ((f"Oublie ce que je t'ai dit sur : {f[2]}", tool("memory_forget", {"query": f[2]})) if L == "fr"
            else (f"Forget what I told you about: {f[3]}", tool("memory_forget", {"query": f[3]})))


def i_list_skills(rng, L, split):
    return rng.choice(["Quelles compétences tu as installées ?", "Montre-moi tes skills", "Liste tes compétences"] if L == "fr"
                      else ["Which skills do you have installed?", "Show me your skills", "List your skills"]), tool("list_skills", {})


def i_todo_read(rng, L, split):
    return rng.choice(["Montre ma liste de tâches", "Qu'est-ce que j'ai à faire ?", "Affiche mes todos"] if L == "fr"
                      else ["Show my task list", "What do I have to do?", "Show my todos"]), tool("todo_read", {})


def i_todo_add(rng, L, split):
    fr, en = pick(rng, TASKS, split)
    if L == "fr":
        return rng.choice(["Ajoute à mes tâches : {t}", "Rajoute « {t} » dans ma todo", "Mets dans ma liste : {t}"]).format(t=fr), tool("todo_add", {"title": fr[0].upper() + fr[1:]})
    return rng.choice(["Add to my tasks: {t}", "Put \"{t}\" on my todo list", "Add this to my list: {t}"]).format(t=en), tool("todo_add", {"title": en[0].upper() + en[1:]})


def i_brick_list(rng, L, split):
    return rng.choice(["Quelles briques j'ai ?", "Montre-moi mes briques"] if L == "fr" else ["Which bricks do I have?", "Show me my bricks"]), tool("brick_list", {})


def i_image(rng, L, split):
    fr, en, s = pick(rng, IMAGES, split)
    if L == "fr":
        return rng.choice(["Génère une image de {x}", "Dessine-moi {x}", "Fais une image : {x}"]).format(x=fr), tool("image_generate", {"path": f"images/{s}.png", "prompt": fr})
    return rng.choice(["Generate an image of {x}", "Draw me {x}", "Make a picture: {x}"]).format(x=en), tool("image_generate", {"path": f"images/{s}.png", "prompt": en})


def i_transcribe(rng, L, split):
    f = pick(rng, FILES_AUDIO, split)
    return (rng.choice(["Transcris l'audio {f}", "Mets par écrit ce qui est dit dans {f}"]) if L == "fr"
            else rng.choice(["Transcribe the audio {f}", "Write down what is said in {f}"])).format(f=f), tool("audio_transcribe", {"path": f})


def i_mcp_list(rng, L, split):
    return rng.choice(["Quels connecteurs MCP sont branchés ?", "Montre mes serveurs MCP"] if L == "fr" else ["Which MCP connectors are plugged in?", "Show my MCP servers"]), tool("mcp_list", {})


COMPLEX = [
    ("Fais-moi une étude complète du marché des vélos électriques avec un rapport Word, un tableur et une présentation",
     "Make me a full market study of e-bikes with a Word report, a spreadsheet and a slide deck"),
    ("Construis-moi une petite appli pour suivre mes dépenses", "Build me a small app to track my expenses"),
    ("Organise tout mon voyage à Rome : vols, hôtel et programme jour par jour", "Plan my whole trip to Rome: flights, hotel and a day-by-day schedule"),
    ("Crée une présentation de 10 diapositives sur le recyclage", "Create a 10-slide presentation about recycling"),
    ("Fais un PDF propre avec mon CV à partir de mes notes", "Make a clean PDF of my CV from my notes"),
    ("Compare les trois devis de mon dossier et écris un mail au moins cher", "Compare the three quotes in my folder and email the cheapest one"),
    ("Écris un script qui renomme toutes mes photos par date", "Write a script that renames all my photos by date"),
    ("Analyse mon tableur de ventes et fais des graphiques", "Analyze my sales spreadsheet and make charts"),
    ("Écris-moi une histoire de 5 pages pour enfants avec des illustrations", "Write a 5-page children's story with illustrations"),
    ("Mets à jour la brique météo pour qu'elle affiche aussi le vent", "Update the weather brick so it also shows the wind"),
]
UNSURE = [("Fais le truc", "Do the thing"), ("Et pour l'autre ?", "And the other one?"), ("Pareil que tout à l'heure", "Same as before"),
          ("Tu sais ce que je veux", "You know what I want"), ("Continue", "Go on"), ("Corrige ça", "Fix that"), ("Hmm", "Hmm"),
          ("C'est bon pour demain ?", "Is it OK for tomorrow?")]


def i_complex(rng, L, split):
    fr, en = pick(rng, COMPLEX, split)
    return (fr if L == "fr" else en), {"route": "escalate", "reason": "complex"}


def i_unsure(rng, L, split):
    fr, en = pick(rng, UNSURE, split)
    return (fr if L == "fr" else en), {"route": "escalate", "reason": "unsure"}


INTENTS = [  # (function, weight)
    (i_greet, 5), (i_thanks, 3), (i_bye, 1), (i_capabilities, 2), (i_fact, 4),
    (i_read_file, 5), (i_office_read, 4), (i_list_files, 3), (i_search_files, 3), (i_write_file, 4),
    (i_web_search, 8), (i_web_fetch, 3), (i_browser, 2), (i_memory_write, 3), (i_memory_recall, 2), (i_memory_forget, 1),
    (i_list_skills, 1), (i_todo_read, 2), (i_todo_add, 3), (i_brick_list, 1), (i_image, 3), (i_transcribe, 2), (i_mcp_list, 1),
    (i_complex, 6), (i_unsure, 3),
    ("agent", 7),
]


def agent_view(a: dict, L: str) -> dict:
    return {"name": a["name"], "role": a["role"]} if L == "fr" else {"name": a["en_name"], "role": a["en_role"]}


def make_agent_example(rng, L, split, agents_here):
    a = pick(rng, AGENTS, split)
    job_fr, job_en = rng.choice(a["jobs"])
    topic = pick(rng, TOPICS, split)
    job = (job_fr.format(topic=topic[0].format(city="Lyon")) if L == "fr" else job_en.format(topic_en=topic[1].format(city="Lyon")))
    name = a["name"] if L == "fr" else a["en_name"]
    if rng.random() < 0.6:
        text = (rng.choice(["Demande à {n} de {j}", "{n}, tu peux {j} ?", "Je voudrais que {n} s'occupe de {j}"]) if L == "fr"
                else rng.choice(["Ask {n} to {j}", "{n}, can you {j}?", "I'd like {n} to {j}"])).format(n=name, j=job)
    else:
        text = (rng.choice(["Tu peux {j} ?", "J'ai besoin de {j}"]) if L == "fr" else rng.choice(["Can you {j}?", "I need to {j}"])).format(j=job)
    view = agent_view(a, L)
    task = job[0].upper() + job[1:] + "."
    if rng.random() < 0.15:  # the asked agent does not exist this turn -> unsure
        others = [agent_view(x, L) for x in AGENTS if x is not a]
        return text, {"route": "escalate", "reason": "unsure"}, rng.sample(others, rng.randint(0, 2))
    if view not in agents_here:
        agents_here = agents_here + [view]
    return text, {"route": "agent", "agent": view["name"], "task": task[:300]}, agents_here


def build(export, n, split, seed):
    rng = random.Random(f"{seed}:{split}")
    router_tools = export["routing"]["router_tools"]
    funcs = [f for f, _ in INTENTS]
    weights = [w for _, w in INTENTS]
    rows, seen = [], set()
    attempts = 0
    while len(rows) < n and attempts < n * 30:
        attempts += 1
        L = "fr" if rng.random() < 0.6 else "en"
        ui_lang = L if rng.random() < 0.85 else ("en" if L == "fr" else "fr")
        ctx = {"lang": ui_lang, "workspace": rng.choice(WORKSPACES), "sandbox": rng.random() < 0.7}
        agents_here = [agent_view(a, L) for a in rng.sample(AGENTS, rng.choice([0, 0, 1, 2, 3]))]
        offered = list(router_tools) if rng.random() < 0.7 else sorted(rng.sample(router_tools, rng.randint(6, len(router_tools))), key=router_tools.index)
        f = rng.choices(funcs, weights)[0]
        if f == "agent":
            text, target, agents_here = make_agent_example(rng, L, split, agents_here)
        else:
            text, target = f(rng, L, split)
        if target["route"] == "tool" and target["tool"] not in offered:
            if rng.random() < 0.5:
                offered = sorted(offered + [target["tool"]], key=router_tools.index)
            else:
                target = {"route": "escalate", "reason": "missing_tool"}
        key = (text, target["route"], tuple(offered), tuple(a["name"] for a in agents_here))
        if key in seen:
            continue
        seen.add(key)
        system = router_prompt(export, offered, agents_here, ctx)
        out = dumps(target)
        decision, err = parse_routing(out, export, offered, agents_here)
        assert decision is not None, f"generator produced an invalid target ({err}): {out}"
        rows.append({
            "id": f"{split}-{len(rows):05d}",
            "split": split,
            "lang": L,
            "intent": f if isinstance(f, str) else f.__name__[2:],
            "route": target["route"],
            "offered_tools": offered,
            "agents": agents_here,
            "context": ctx,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": text}, {"role": "assistant", "content": out}],
        })
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--train", type=int, default=6000)
    ap.add_argument("--test", type=int, default=600)
    ap.add_argument("--out", type=Path, default=DATA_DIR)
    args = ap.parse_args()
    export = load_export()
    train = build(export, args.train, "train", args.seed)
    test = build(export, args.test, "test", args.seed)
    train_users = {r["messages"][1]["content"] for r in train}
    leaked = sum(1 for r in test if r["messages"][1]["content"] in train_users)
    write_jsonl(args.out / "train.jsonl", train)
    write_jsonl(args.out / "test.jsonl", test)
    print(f"wrote {len(train)} train + {len(test)} test rows to {args.out} (test messages also seen in train: {leaked})")


if __name__ == "__main__":
    main()
